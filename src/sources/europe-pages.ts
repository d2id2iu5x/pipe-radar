import { load } from "cheerio";
import { inEuropeanScope, normalizeCountry } from "../domain/europe.js";
import { isRelevantJob } from "../domain/relevance.js";
import type { RawJob, SourceKind, SourceResult } from "../domain/types.js";
import { fetchSource } from "./http.js";
import { extractJobPostings } from "./jsonld.js";
import type { SourceAdapter } from "./types.js";

/** Conservative robots check. Unknown/unreadable policy stops the new adapter. */
export function robotsAllows(robots: string, url: string): boolean {
  const groups: { agents:string[]; rules:{allow:boolean; path:string}[] }[] = [];
  let group: typeof groups[number] | null = null;
  let hasDirective = false;
  for (const line of robots.split(/\r?\n/)) {
    const match = line.replace(/#.*/, "").trim().match(/^(user-agent|allow|disallow)\s*:\s*(.*)$/i);
    if (!match) continue;
    const directive = match[1]!.toLowerCase(), value = match[2]!.trim();
    if (directive === "user-agent") {
      if (!group || hasDirective) { group = {agents:[],rules:[]}; groups.push(group); hasDirective = false; }
      group.agents.push(value.toLowerCase());
    } else if (group) { hasDirective = true; if (value) group.rules.push({allow:directive === "allow",path:value}); }
  }
  const specific = groups.filter(g => g.agents.some(a => a !== "*" && "pipe radar".includes(a)));
  const chosen = specific.length ? specific : groups.filter(g => g.agents.includes("*"));
  const target = new URL(url); const path = target.pathname + target.search;
  const matches = chosen.flatMap(g => g.rules).filter(rule => {
    const end = rule.path.endsWith("$");
    const pattern = (end ? rule.path.slice(0,-1) : rule.path).split("*").map(part => part.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")).join(".*");
    return new RegExp("^" + pattern + (end ? "$" : "")).test(path);
  }).sort((a,b) => b.path.replace(/[*$]/g,"").length - a.path.replace(/[*$]/g,"").length || Number(b.allow) - Number(a.allow));
  return matches[0]?.allow ?? true;
}
// Silverhand publishes its own labelled detail card without JobPosting markup.
// Never infer a salary from a per diem, or an offer from a list/expired page.
export function silverhandDetail(html: string, url: string): RawJob[] {
  const parsed = new URL(url);
  if (parsed.origin !== "https://silverhand.eu" || !/^\/job\/[^/]+\/?$/.test(parsed.pathname)) return [];
  const $ = load(html);
  const main = $("body.single-job main");
  const title = main.find("h1").first().text().replace(/\s+/g," ").trim();
  const content = main.find(".entry-content").first();
  const ref = content.text().match(/Numer referencyjny oferty:\s*(\d+)/i)?.[1];
  if (!title || !ref || !main.find(".job-item__button a").toArray().some(el => $(el).text().trim() === "Aplikuj")
      || /oferta (?:jest )?(?:nieaktualna|archiwalna|wygasła)|rekrutacja zakończona/i.test(main.text())) return [];
  const fields = new Map<string,string>();
  main.find(".job-sum-up__item-content").each((_,el) => {
    const key = $(el).children("span").text().toLowerCase().trim();
    const value = $(el).children("p").text().replace(/\s+/g," ").trim();
    if (key && value) fields.set(key,value);
  });
  const location = fields.get("lokalizacja");
  if (!location) return [];
  const country = location.split(",").map(s => s.trim()).find(s => s && inEuropeanScope(s));
  if (!country) return [];
  const description = content.find("li").toArray().map(el => $(el).text().trim()).join(" ").replace(/\s+/g," ").trim();
  if (!description) return [];
  return [{ sourceId:"silverhand", sourceKind:"portal", sourceJobId:ref, url, title,
    company:"Silverhand", location, country:normalizeCountry(country), rate:fields.get("stawka"),
    housing:fields.get("zakwaterowanie"), description }];
}

const CONFIG: {id:string; kind:SourceKind; roots:string[]}[] = [
  {id:"bilfinger",kind:"employer",roots:["pipefitter","Rohrschlosser","pijpfitter","tuyauteur","industrirørlegger","Rohrleitungsbauer","instrumentatie"].map(q => "https://jobs.bilfinger.com/search/?" + new URLSearchParams({q}))},
  {id:"silverhand",kind:"portal",roots:["https://silverhand.eu/oferty-pracy/", ...[2,3,4,5,6].map(page => `https://silverhand.eu/oferty-pracy/page/${page}/`)]}
];
export function createEuropeanPageAdapters(): SourceAdapter[] {
  return CONFIG.map(({id,kind,roots}) => ({id,kind,async scan(context) {
    const startedAt = context.now().toISOString();
    const jobs = new Map<string,RawJob>(); let requests = 0, succeeded = 0, failed = 0, blocked = false;
    const origin = new URL(roots[0]!).origin;
    const policy = await fetchSource({url:origin + "/robots.txt",fetcher:context.fetcher,timeoutMs:10000});
    requests += policy.attempts;
    if (policy.status !== "success" && policy.httpStatus !== 404) return {sourceId:id,sourceKind:kind,status:policy.status === "blocked" ? "blocked" : "failed",jobs:[],startedAt,finishedAt:context.now().toISOString(),http:{requests,succeeded,failed:1},diagnosticCode:"robots-unavailable"};
    const robots = policy.httpStatus === 404 ? "" : policy.body;
    const details = new Set<string>();
    const add = (html:string,url:string) => {
      const postings = extractJobPostings(html,url,new Date(startedAt));
      if (id === "silverhand" && !postings.length) postings.push(...silverhandDetail(html,url));
      for (const job of postings) if (isRelevantJob({title:job.title,description:job.description}) && inEuropeanScope(job.country)) {
        jobs.set(job.sourceJobId,{...job,sourceId:id,sourceKind:kind});
      }
    };
    for (const root of roots) {
      if (!robotsAllows(robots,root)) { blocked = true; failed++; continue; }
      const response = await fetchSource({url:root,fetcher:context.fetcher,timeoutMs:10000});requests += response.attempts;
      if (response.status !== "success") { blocked ||= response.status === "blocked"; failed++; continue; }
      succeeded++; add(response.body,root);
      const $ = load(response.body);
      $("a[href]").each((_,el) => {
        const title = $(el).text().trim();
        if (!isRelevantJob({title,description:title})) return;
        try { const url = new URL($(el).attr("href") || "",root);url.hash="";
          if (url.origin === origin && url.protocol === "https:" && !url.username && !url.password &&
              (id !== "silverhand" || /^\/job\/[^/]+\/?$/.test(url.pathname)) && robotsAllows(robots,url.href)) details.add(url.href);
        } catch { /* ignore malformed links */ }
      });
    }
    for (const url of [...details].slice(0,30)) {
      const response = await fetchSource({url,fetcher:context.fetcher,timeoutMs:10000});requests += response.attempts;
      if (response.status !== "success") { blocked ||= response.status === "blocked"; failed++; continue; }
      succeeded++; add(response.body,url);
    }
    // Bounded discovery is never exhaustive: absence must not archive an old ad.
    const status:SourceResult["status"] = succeeded ? "partial" : blocked ? "blocked" : "failed";
    return {sourceId:id,sourceKind:kind,status,jobs:[...jobs.values()],startedAt,finishedAt:context.now().toISOString(),http:{requests,succeeded,failed},diagnosticCode:blocked?"robots-or-access-blocked":"bounded-european-discovery"};
  }}));
}
