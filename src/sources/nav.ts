import type { RawJob, SourceResult } from "../domain/types.js";
import { isRelevantJob } from "../domain/relevance.js";
import { inEuropeanScope } from "../domain/europe.js";
import { fetchSource } from "./http.js";
import type { SourceAdapter } from "./types.js";

// Official schema: https://pam-stilling-feed.nav.no/api/openapi.json
const ORIGIN = "https://pam-stilling-feed.nav.no";
const FEED = "/api/v1/feed";
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
type Row = Record<string, unknown>;
const row = (value: unknown): Row => value && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
const text = (value: unknown) => typeof value === "string" ? value.trim() : "";

function apiPath(value: unknown, detailId?: string): string | null {
  const url = URL.parse(text(value), ORIGIN);
  if (!text(value) || !url || url.origin !== ORIGIN || url.username || url.password || url.search || url.hash) return null;
  const path = url.pathname;
  if (detailId) return path === "/api/v1/feedentry/" + detailId ? path : null;
  return path === FEED || (path.startsWith(FEED + "/") && UUID.test(path.slice(FEED.length + 1))) ? path : null;
}

function rawJob(ad: Row, entry: Row, uuid: string): RawJob | null {
  const title = text(ad.title) || text(entry.title);
  if (!title || !isRelevantJob({ title })) return null;
  const location = row(Array.isArray(ad.workLocations) ? ad.workLocations[0] : null);
  const country = text(location.country) || "Nie podano";
  if (!inEuropeanScope(country)) return null;
  // Link to NAV for the full listing. Do not copy contactList or free text with personal details.
  return {
    sourceId: "nav", sourceJobId: uuid, sourceKind: "official-api",
    url: "https://arbeidsplassen.nav.no/stillinger/stilling/" + uuid,
    title, company: text(row(ad.employer).name) || text(entry.businessName) || "Nie podano",
    country, location: text(location.city) || text(location.municipal) || text(entry.municipal) || undefined,
    employmentType: text(ad.engagementtype) || undefined, publishedAt: text(ad.published) || undefined
  };
}

export function createNavAdapter(): SourceAdapter {
  return {
    id: "nav",
    kind: "official-api",
    async scan(context) {
      const start = context.now();
      const token = context.env?.NAV_FEED_TOKEN?.trim();
      const jobs = new Map<string, RawJob>();
      const inactiveIds = new Set<string>();
      const http = { requests: 0, succeeded: 0, failed: 0 };
      let cursor: Record<string, string> | undefined;
      function result(status: SourceResult["status"], diagnosticCode?: string): SourceResult {
        return {
          sourceId: "nav", sourceKind: "official-api", status, jobs: [...jobs.values()], inactiveIds: [...inactiveIds],
          startedAt: start.toISOString(), finishedAt: context.now().toISOString(), http,
          ...(cursor ? { cursor } : {}), ...(diagnosticCode ? { diagnosticCode } : {})
        };
      }
      if (!token) return result("blocked", "missing-nav-token");

      // Only call strictly checked paths. Never forward a bearer token through redirects.
      const request = async (path: string, validators?: Record<string, string>) => {
        const headers = new Headers({ Authorization: "Bearer " + token, Accept: "application/json" });
        if (validators?.etag) headers.set("If-None-Match", validators.etag);
        if (validators?.lastModified) headers.set("If-Modified-Since", validators.lastModified);
        const response = await fetchSource({
          url: ORIGIN + path, timeoutMs: 10_000, headers,
          fetcher: (url, options) => context.fetcher(url, { ...options, redirect: "error" })
        });
        http.requests += response.attempts;
        if (response.status === "success" || response.httpStatus === 304) http.succeeded++;
        else http.failed++;
        return response;
      };
      const withdraw = (id: string) => {
        jobs.delete(id);
        inactiveIds.add("nav:" + id);
      };

      // Without a date this feed starts years in the past. Poll the last page
      // again until it provides a successor. Validators belong to one page only.
      const first = apiPath(context.cursor?.nextUrl ?? FEED);
      if (!first) return result("failed", "nav-invalid-cursor");
      cursor = context.cursor && Object.keys(context.cursor).length
        ? { ...context.cursor, nextUrl: first }
        : { nextUrl: first, lastModified: new Date(start.getTime() - 86_400_000).toUTCString() };
      const maxPages = Math.max(1, Math.min(50, context.maxPages ?? 5));
      const visited = new Set<string>();
      for (let page = 0; page < maxPages; page++) {
        const path: string = cursor.nextUrl!;
        if (visited.has(path)) return result("partial", "nav-page-cycle");
        visited.add(path);
        const response = await request(path, cursor);
        if (response.httpStatus === 304) return result("success");
        if (response.status !== "success") return result(page ? "partial" : response.status, response.diagnosticCode || "nav-feed-failed");
        let feed: Row;
        try { feed = row(JSON.parse(response.body)); }
        catch { return result(page ? "partial" : "failed", "nav-invalid-feed"); }
        if (!Array.isArray(feed.items)) return result(page ? "partial" : "failed", "nav-invalid-feed");

        let issue = "";
        // Details always reflect the latest state. Avoid requesting earlier
        // revisions of the same vacancy or one already withdrawn on this page.
        const latest = new Map<string, Row>();
        for (const item of feed.items) {
          const line = row(item), entry = row(line._feed_entry), id = text(entry.uuid);
          if (!UUID.test(id)) { issue = "nav-invalid-entry"; continue; }
          latest.set(id, line);
        }
        let blocked = false;
        for (const [id, line] of latest) {
          const entry = row(line._feed_entry);
          if (entry.status === "INACTIVE") { withdraw(id); continue; }
          if (entry.status !== "ACTIVE") { issue = "nav-invalid-entry"; continue; }
          if (blocked || !isRelevantJob({ title: text(entry.title) || text(line.title) })) continue;
          const detailPath = apiPath(line.url, id);
          if (!detailPath) { issue = "nav-invalid-detail-url"; continue; }
          const detail = await request(detailPath);
          if (detail.status !== "success") {
            blocked = detail.status === "blocked";
            issue = detail.diagnosticCode || "nav-detail-failed";
            continue;
          }
          let record: Row;
          try { record = row(JSON.parse(detail.body)); }
          catch { issue = "nav-invalid-detail"; continue; }
          if (record.uuid !== id) { issue = "nav-invalid-detail"; continue; }
          if (record.status === "INACTIVE") { withdraw(id); continue; }
          // The production schema uses ad_content, the earlier guide calls it json.
          const ad = row("ad_content" in record ? record.ad_content : record.json);
          if (record.status !== "ACTIVE" || ad.uuid !== id || !text(ad.title)) { issue = "nav-invalid-detail"; continue; }
          if (Date.parse(text(ad.expires)) <= start.getTime()) { withdraw(id); continue; }
          const job = rawJob(ad, entry, id);
          if (job) {
            jobs.set(id, job);
            inactiveIds.delete("nav:" + id);
          }
        }
        // Keep the checkpoint before any incomplete page so detail failures can recover.
        if (issue) return result("partial", issue);
        if (feed.next_url == null) {
          const current = apiPath(feed.feed_url ?? path);
          if (!current) return result("partial", "nav-invalid-cursor");
          cursor = { nextUrl: current };
          const etag = response.headers.get("etag"), lastModified = response.headers.get("last-modified");
          if (etag) cursor.etag = etag;
          if (lastModified) cursor.lastModified = lastModified;
          return result("success");
        }
        const next = apiPath(feed.next_url);
        if (!next || visited.has(next)) return result("partial", "nav-invalid-cursor");
        cursor = { nextUrl: next };
      }
      return result("partial", "nav-page-limit");
    }
  };
}
