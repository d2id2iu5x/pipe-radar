import { describe, expect, it, vi } from "vitest";
import { createNavAdapter } from "../../src/sources/nav.js";

const now = () => new Date("2026-09-24T12:00:00.000Z");
const origin = "https://pam-stilling-feed.nav.no";
const env = { NAV_FEED_TOKEN: "test-token" };
const uuid = "eaf24c4a-0b75-4116-aeed-8cd2ad7119cc";
const second = "dab79afa-a60b-4b79-bc91-826f8e98f187";
const page = "/api/v1/feed/" + second;
const url = "/api/v1/feedentry/" + uuid;
const active = { url, _feed_entry: { uuid, status: "ACTIVE", title: "Industrirørlegger" } };
const inactive = { _feed_entry: { uuid, status: "INACTIVE", businessName: "Old employer" } };
const ad = {
  uuid, title: "Industrirørlegger", employer: { name: "Example Yard AS" },
  workLocations: [{ city: "Bergen", country: "NORGE" }], published: "2026-09-24T08:00:00Z",
  description: "<p>Pipefitting</p>", contactList: [{ name: "Private contact" }]
};
const feed = (items: unknown[], next_url: string | null = null) =>
  Response.json({ items, next_url }, { headers: { ETag: '"hint"', "Last-Modified": now().toUTCString() } });
const detail = () => Response.json({ uuid, status: "ACTIVE", ad_content: ad });
function sequence(...responses: Response[]) {
  return vi.fn<typeof fetch>(async () => {
    const next = responses.shift();
    if (!next) throw new Error("Unplanned request");
    return next;
  });
}

describe("NAV vacancy feed", () => {
  it("reports missing credentials without making any test-token requests", async () => {
    const fetcher = sequence();
    const result = await createNavAdapter().scan({ now, fetcher, env: {} });
    expect(result).toMatchObject({ status: "blocked", diagnosticCode: "missing-nav-token", jobs: [] });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("reads official FeedLine and FeedEntryContent, starting recently and excluding unrelated titles", async () => {
    const unrelated = { _feed_entry: { uuid: second, status: "ACTIVE", title: "Office Manager" } };
    const fetcher = sequence(feed([active, unrelated], page), detail());
    const result = await createNavAdapter().scan({ now, fetcher, env, maxPages: 1 });
    expect(result.status).toBe("partial");
    expect(result.jobs).toMatchObject([{
      sourceKind: "official-api", sourceJobId: uuid, title: "Industrirørlegger", company: "Example Yard AS",
      country: "NORGE", location: "Bergen", url: "https://arbeidsplassen.nav.no/stillinger/stilling/" + uuid
    }]);
    expect(JSON.stringify(result)).not.toContain("Private contact");
    expect(fetcher.mock.calls.map(([uri]) => String(uri))).toEqual([origin + "/api/v1/feed", origin + url]);
    const headers = new Headers(fetcher.mock.calls[0]?.[1]?.headers);
    expect(headers.get("authorization")).toBe("Bearer test-token");
    expect(headers.get("if-modified-since")).toBe("Wed, 23 Sep 2026 12:00:00 GMT");
    expect(fetcher.mock.calls.every(([, options]) => options?.redirect === "error")).toBe(true);
    expect(result.cursor).toEqual({ nextUrl: page });
  });

  it("accepts the documented json variant and uses the latest detail over an older withdrawal", async () => {
    const fetcher = sequence(feed([inactive, active]), Response.json({ uuid, status: "ACTIVE", json: ad }));
    const result = await createNavAdapter().scan({ now, fetcher, env });
    expect(result.jobs).toHaveLength(1);
    expect(result.inactiveIds).toEqual([]);
  });

  it("withdraws a vacancy even when NAV removed its title and employer", async () => {
    const fetcher = sequence(feed([inactive]));
    const result = await createNavAdapter().scan({ now, fetcher, env });
    expect(result.inactiveIds).toEqual(["nav:" + uuid]);
    expect(result.jobs).toEqual([]);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(JSON.stringify(result)).not.toContain("Old employer");
  });

  it("removes a vacancy deactivated between listing and detail", async () => {
    const fetcher = sequence(feed([active]), Response.json({ uuid, status: "INACTIVE", ad_content: null }));
    const result = await createNavAdapter().scan({ now, fetcher, env });
    expect(result.inactiveIds).toEqual(["nav:" + uuid]);
    expect(result.jobs).toEqual([]);
  });

  it("uses the last row for duplicate IDs and does not request details after a withdrawal", async () => {
    const fetcher = sequence(feed([active, active, inactive]));
    const result = await createNavAdapter().scan({ now, fetcher, env });
    expect(fetcher).toHaveBeenCalledOnce();
    expect(result.inactiveIds).toEqual(["nav:" + uuid]);
    expect(result.jobs).toEqual([]);
  });

  it("rejects expired details even if still marked active", async () => {
    const expired = { ...ad, expires: "2026-09-24T11:59:59Z" };
    const fetcher = sequence(feed([active]), Response.json({ uuid, status: "ACTIVE", ad_content: expired }));
    const result = await createNavAdapter().scan({ now, fetcher, env });
    expect(result.jobs).toEqual([]);
    expect(result.inactiveIds).toEqual(["nav:" + uuid]);
  });

  it("pins the actual feed_url returned by the first time-based request", async () => {
    const fetcher = sequence(Response.json({ items: [], feed_url: page }, { headers: { ETag: '"v1"' } }));
    const result = await createNavAdapter().scan({ now, fetcher, env });
    expect(result.cursor).toEqual({ nextUrl: page, etag: '"v1"' });
  });

  it("does not keep calling a blocked detail endpoint", async () => {
    const other = { url: "/api/v1/feedentry/" + second, _feed_entry: { ...active._feed_entry, uuid: second } };
    const fetcher = sequence(feed([active, other]), new Response(null, { status: 403 }));
    const result = await createNavAdapter().scan({ now, fetcher, env });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ status: "partial", diagnosticCode: "access-blocked", jobs: [] });
  });

  it("follows pages without reusing validators across pages and polls the final page again on 304", async () => {
    const fetcher = sequence(feed([], page), feed([inactive]), new Response(null, { status: 304 }));
    const adapter = createNavAdapter();
    const first = await adapter.scan({ now, fetcher, env });
    expect(first.status).toBe("success");
    expect(first.cursor).toEqual({ nextUrl: page, etag: '"hint"', lastModified: now().toUTCString() });
    expect(new Headers(fetcher.mock.calls[1]?.[1]?.headers).has("if-modified-since")).toBe(false);
    const second = await adapter.scan({ now, fetcher, env, cursor: first.cursor });
    expect(fetcher.mock.calls[2]?.[0]).toBe(origin + page);
    expect(new Headers(fetcher.mock.calls[2]?.[1]?.headers).get("if-none-match")).toBe('"hint"');
    expect(second.cursor).toEqual(first.cursor);
    expect(second.status).toBe("success");
  });

  it("retries the same page after failed details, without caching an incomplete page", async () => {
    const fetcher = sequence(feed([active], "/api/v1/feed/" + uuid), new Response(null, { status: 500 }));
    const result = await createNavAdapter().scan({ now, env, fetcher, cursor: { nextUrl: page } });
    expect(result.status).toBe("partial");
    expect(result.cursor).toEqual({ nextUrl: page });
  });

  it("rejects unexpected schemas instead of claiming a successful scan", async () => {
    const fetcher = sequence(Response.json({ content: [] }));
    const result = await createNavAdapter().scan({ now, env, fetcher });
    expect(result.status).toBe("failed");
    expect(result.jobs).toEqual([]);
  });

  it.each(["https://example.org" + page, "http://pam-stilling-feed.nav.no" + page, "/api/publicToken", "/api/v1/feed/../other", "//example.org" + page])(
    "never follows untrusted saved or received feed path %s", async (nextUrl) => {
      const fetcher = sequence(feed([], nextUrl));
      const adapter = createNavAdapter();
      const fromDisk = await adapter.scan({ now, env, fetcher, cursor: { nextUrl } });
      expect(fetcher).not.toHaveBeenCalled();
      expect(fromDisk.status).toBe("failed");
      const fromNav = await adapter.scan({ now, env, fetcher });
      expect(fetcher).toHaveBeenCalledOnce();
      expect(fromNav.status).not.toBe("success");
      expect(fromNav.cursor?.nextUrl).not.toBe(nextUrl);
    }
  );

  it.each(["https://example.org" + url, "/api/v1/feedentry/" + second, "/api/v1/auth"])(
    "does not send credentials to an unexpected detail URL %s", async (badUrl) => {
      const fetcher = sequence(feed([{ ...active, url: badUrl }]));
      const result = await createNavAdapter().scan({ now, env, fetcher });
      expect(fetcher).toHaveBeenCalledOnce();
      expect(result.status).not.toBe("success");
      expect(result.jobs).toEqual([]);
    }
  );
});
