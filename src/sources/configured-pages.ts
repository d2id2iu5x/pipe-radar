import { load } from "cheerio";
import type { RawJob, SourceKind, SourceResult } from "../domain/types.js";
import { isRelevantJob } from "../domain/relevance.js";
import { foldEuropean, normalizeCountry } from "../domain/europe.js";
import { fetchSource } from "./http.js";
import { robotsAllows } from "./europe-pages.js";
import { extractJobPostings } from "./jsonld.js";
import { SOURCE_CONFIG } from "./source-config.js";
import type { SourceAdapter } from "./types.js";

type ConfiguredId = Exclude<keyof typeof SOURCE_CONFIG, "finn">;
const KINDS: Record<ConfiguredId, SourceKind> = {
  adecco: "employer", simona: "employer", soprana: "employer",
  mojaNorwegia: "portal", vaia: "aggregator"
};

function preserveVaiaIdentity(job: RawJob): RawJob {
  const url = new URL(job.url);
  // Stable URL vacancy IDs are distinct even if JSON-LD repeats a publisher identifier.
  const sourceJobId = url.hostname === "talents.vaia.com"
    ? url.pathname.match(/^\/companies\/.+-([0-9]+)\/?$/)?.[1]
    : undefined;
  const country = normalizeCountry(job.country);
  const countryKnown = !["", "nie podano", "unknown", "not specified"].includes(foldEuropean(country));
  // This is a review flag, never a replacement inferred from title or recruiter name.
  const bodyClaimsNorway = /\b(?:praca|pracy)\s+w\s+norwegii\b|\bwork(?:ing)?\s+in\s+norway\b/i.test(job.description ?? "");
  return {
    ...job,
    sourceJobId: sourceJobId ?? `${url.origin}${url.pathname}`,
    reportedSourceJobId: job.sourceJobId,
    conflicts: [...new Set([...(job.conflicts ?? []), ...(countryKnown && country !== "Norwegia" && bodyClaimsNorway ? ["country"] : [])])]
  };
}

function linkAt(value: string, base: string): URL | null {
  const url = URL.parse(value,base);
  if (!value || !url || url.origin !== new URL(base).origin || url.username || url.password) return null;
  url.hash = "";
  return url;
}

function discover(id: ConfiguredId, html: string, root: string, links: Set<string>): boolean {
  if (id === "adecco") {
    const $ = load(html,{xml:true});
    const rows = $("urlset > url > loc");
    rows.each((_,el) => {
      const url = linkAt($(el).text().trim(),root);
      if (!url) return;
      const slug = url.pathname.match(/^\/nb-no\/ledige-stillinger\/([^/]+)\/[^/]+\/?$/)?.[1];
      if (!slug) return;
      try {
        const title = decodeURIComponent(slug).replace(/[-_]/g," ");
        if (isRelevantJob({title})) links.add(url.href);
      } catch { /* malformed encoding in sitemap */ }
    });
    return rows.length > 0;
  }
  const $ = load(html);
  const base = linkAt($("base[href]").first().attr("href") ?? "",root)?.href ?? root;
  $("a[href]").each((_,el) => {
    const a = $(el);
    const title = (id === "simona" ? a.parent().children("h2.fs-20").text() || a.text() : a.text()).trim();
    if (!isRelevantJob({title})) return;
    const url = linkAt(a.attr("href") ?? "",base);
    if (!url) return;
    if (id === "mojaNorwegia" && !/^\/ogloszenia_o_prace\/[^/]+-s\d+\.html$/.test(url.pathname)) return;
    if (id === "soprana" && !/^\/no\/jobbtilbud\/[a-z0-9-]+\/?$/i.test(url.pathname)) return;
    if (id === "vaia" && !/^\/companies\/moja-norwegia\/.+-\d+\/?$/.test(url.pathname)) return;
    links.add(url.href);
  });
  switch (id) {
    case "simona": return /Open positions/i.test($(".block-box_list").text()) && $(".block-box_list h2.fs-20").length > 0;
    case "mojaNorwegia": return $("#mnShovelList h2 > a.title.more[href], h2.sobi2ItemTitle > a[href]").length > 0;
    case "vaia": return $("main h1").text().trim() === "Moja Norwegia" && $("link[rel=canonical]").attr("href") === root;
    case "soprana": return $("a[href*='/no/jobbtilbud/']").length > 1;
  }
}

function adapter(id: ConfiguredId, roots: readonly string[]): SourceAdapter {
  const kind = KINDS[id];
  return {
    id, kind,
    async scan(context) {
      const startedAt = context.now().toISOString();
      const jobs = new Map<string,RawJob>();
      const discovered = new Set<string>();
      let requests = 0, succeeded = 0, failed = 0;
      let blocked = false, missing = false, recognized = false;
      const origin = new URL(roots[0]!).origin;
      function finish(status: SourceResult["status"], diagnosticCode?: string): SourceResult {
        return {sourceId:id, sourceKind:kind, status, jobs:[...jobs.values()], startedAt,
          finishedAt:context.now().toISOString(), http:{requests,succeeded,failed},
          ...(diagnosticCode ? {diagnosticCode} : {})};
      }
      const policy = await fetchSource({url:origin+"/robots.txt",fetcher:context.fetcher,timeoutMs:10000});
      requests += policy.attempts;
      if (policy.status !== "success" && policy.httpStatus !== 404) {
        failed++;
        return finish(policy.status, "robots-unavailable");
      }
      async function read(url:string) {
        if (!robotsAllows(policy.body,url)) { blocked = true; failed++; return null; }
        const result = await fetchSource({url,fetcher:context.fetcher,timeoutMs:10000});
        requests += result.attempts;
        if (result.status !== "success") { failed++; blocked ||= result.status === "blocked"; return null; }
        succeeded++;
        return result.body;
      }
      function collect(html:string, url:string, index=false) {
        const found = extractJobPostings(html,url,new Date(startedAt));
        for (const raw of found) {
          if (!isRelevantJob(raw) || !linkAt(raw.url,url) || (index && raw.url === url)) continue;
          const item = id === "vaia" ? preserveVaiaIdentity(raw) : raw;
          if (id === "adecco" && /^adeccocms$/i.test(item.company)) item.company = "Adecco";
          jobs.set(item.sourceJobId, {...item,sourceId:id,sourceKind:kind});
        }
        return found.length;
      }
      for (const root of roots) {
        const index = await read(root);
        if (!index) continue;
        const knownLayout = discover(id,index,root,discovered);
        const structured = id !== "adecco" && collect(index,root,true) > 0;
        recognized ||= knownLayout || structured;
      }
      if (!succeeded) return finish(blocked ? "blocked" : "failed",blocked ? "access-blocked" : "index-unavailable");
      for (const url of [...discovered].slice(0,20)) {
        const detail = await read(url);
        if (detail && !collect(detail,url)) missing = true;
      }
      if (failed || blocked) return finish("partial",blocked ? "access-blocked" : "page-unavailable");
      if (missing) return finish("partial","missing-job-markup");
      if (!recognized && !jobs.size) return finish("partial","unrecognized-index");
      if (!jobs.size) return finish("partial","no-matching-listings");
      if (discovered.size > 20 || id === "mojaNorwegia" || id === "vaia") return finish("partial","limited-search");
      return finish("success");
    }
  };
}

export function createConfiguredPageAdapters(): SourceAdapter[] {
  return (Object.entries(SOURCE_CONFIG) as [keyof typeof SOURCE_CONFIG, readonly string[]][])
    .filter((entry): entry is [ConfiguredId, readonly string[]] => entry[0] !== "finn")
    .map(([id, roots]) => adapter(id, roots));
}
