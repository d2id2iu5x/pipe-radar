import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { createConfiguredPageAdapters } from "../../src/sources/configured-pages.js";

describe("configured public career pages", () => {
  it("reads just the relevant same-origin Norwegian detail from Adecco's sitemap", async () => {
    const root = "https://www.adecco.com/nb-no/ledige-stillinger/";
    const index = '<urlset>'+[root+'pipe-fitter-oslo/pipefitter-42',root+'kontor-oslo/other',root.replace("www.adecco.com","other.example")+'pipe-fitter-oslo/evil'].map(u=>'<url><loc>'+u+'</loc></url>').join("")+'</urlset>';
    const detail = readFileSync("tests/fixtures/pages/job-detail.html", "utf8");
    const fetcher = vi.fn<typeof fetch>(async input => new Response(String(input).endsWith("robots.txt") ? "User-agent: *\nAllow: /" : String(input).includes("pipefitter-42") ? detail : index));
    const result = await createConfiguredPageAdapters()[0]!.scan({ fetcher, now: () => new Date("2026-09-24T12:00:00.000Z") });
    expect(result.jobs[0]?.title).toMatch(/pipefitter/i);
    expect(result.jobs[0]?.url).toBe("https://www.adecco.com/nb-no/jobs/pipefitter-42");
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual(["https://www.adecco.com/robots.txt","https://www.adecco.com/sitemap-jobs-norway-nb.xml",root+"pipe-fitter-oslo/pipefitter-42"]);
  });

  it("reports a blocked configured page without inventing jobs", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => new Response("Verify you are human", { status: 403 }));
    const result = await createConfiguredPageAdapters()[0]!.scan({ fetcher, now: () => new Date("2026-09-24T12:00:00.000Z") });
    expect(result).toMatchObject({ status: "blocked", jobs: [] });
  });

  it("reports total HTTP failure as failed, not partial", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => new Response("down", { status: 500 }));
    const result = await createConfiguredPageAdapters()[0]!.scan({ fetcher, now: () => new Date("2026-09-24T12:00:00.000Z") });
    expect(result.status).toBe("failed");
  });

  it("does not claim success for an unparseable 200 page", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => new Response("<html><body>unexpected layout</body></html>"));
    const result = await createConfiguredPageAdapters()[0]!.scan({ fetcher, now: () => new Date("2026-09-24T12:00:00.000Z") });
    expect(result.status).toBe("partial");
  });

  it("honours a same-origin base, deduplicates results from categories and removes fragments",async () => {
    const host = "https://www.mojanorwegia.pl";
    const index = '<base href="'+host+'"><div id="mnShovelList"><h2><a class="title more" href="ogloszenia_o_prace/stocznia-s123.html#c28">Monterzy rurociągów</a></h2></div>';
    const detail = '<script src="/recaptcha/api.js"></script><script type="application/ld+json">{"@type":"JobPosting","title":"Monter rurociągów"}</script>';
    const fetcher = vi.fn<typeof fetch>(async input => new Response(String(input).endsWith("robots.txt") ? "User-agent: *\nAllow: /" : String(input).endsWith("s123.html") ? detail : index));
    const result = await createConfiguredPageAdapters().find(a => a.id === "mojaNorwegia")!.scan({fetcher,now:()=>new Date()});
    expect(result.jobs.map(j=>j.url)).toEqual([host+"/ogloszenia_o_prace/stocznia-s123.html"]);
    expect(fetcher.mock.calls.filter(([url])=>String(url).includes("s123"))).toHaveLength(1);
    expect(result.status).toBe("partial");
  });

  it("follows Soprana on its current domain, never counts missing markup as a full scan", async () => {
    const root = "https://www.soprana.no/no/jobbtilbud/";
    const fetcher = vi.fn<typeof fetch>(async u => new Response(String(u).endsWith("robots.txt") ? "User-agent: *\nDisallow: /no/jobbtilbud/private/" :
      String(u) === root ? '<a href="public/">Pipefitters</a><a href="private/">Pipefitters</a>' : "<p>Not a vacancy</p>"));
    const result = await createConfiguredPageAdapters().find(a=>a.id==="soprana")!.scan({fetcher,now:()=>new Date()});
    expect(fetcher.mock.calls.map(([url])=>url)).toEqual(["https://www.soprana.no/robots.txt",root,root+"public/"]);
    expect(result).toMatchObject({status:"partial",jobs:[]});
  });

  it("distinguishes a readable career page with no matching jobs from an access denial", async () => {
    const fetcher = vi.fn<typeof fetch>(async u=>new Response(String(u).endsWith("robots.txt") ? "User-agent: *\nAllow: /" :
      '<div class="block-box_list"><h2>Open positions</h2><h2 class="fs-20">Accountant</h2><a href="/job/">More</a></div>'));
    const result=await createConfiguredPageAdapters().find(a=>a.id==="simona")!.scan({fetcher,now:()=>new Date()});
    expect(result).toMatchObject({status:"partial",diagnosticCode:"no-matching-listings",jobs:[]});
  });
});
