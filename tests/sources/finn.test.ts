import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { createFinnAdapter } from "../../src/sources/finn.js";

describe("FINN adapter", () => {
  it("recognises the FINN wrapper and keeps the secure listing URL and ID",async()=>{
    const url="https://www.finn.no/job/ad/1234";
    const posting={"@type":"JobPosting",title:"Industrirørlegger",url:"http://www.finn.no/job/ad/1234",description:"<p>First</p><p>Second</p>",validThrough:"2026-12-16"};
    const page='<script type="application/ld+json">'+JSON.stringify({"script:ld+json":posting})+'</script>';
    const fetcher=vi.fn<typeof fetch>(async u=>new Response(String(u)===url?page:'<a href="/job/ad/1234">Pipefitter</a>'));
    const result=await createFinnAdapter().scan({fetcher,now:()=>new Date("2026-12-16T18:00:00Z")});
    expect(result.jobs).toMatchObject([{url,sourceJobId:"1234",description:"First Second"}]);
    const later=await createFinnAdapter().scan({fetcher,now:()=>new Date("2026-12-17T00:00:00Z")});
    expect(later).toMatchObject({status:"partial",jobs:[]});
  });
  it("does not mark a 200 page without structured evidence as a successful scan",async()=>{
    const fetcher=vi.fn<typeof fetch>(async u=>new Response(String(u).includes("/job/ad/")?"<h1>Pipefitter</h1>":'<a href="/job/ad/22">Pipefitter</a>'));
    expect(await createFinnAdapter().scan({fetcher,now:()=>new Date()})).toMatchObject({status:"partial",jobs:[],diagnosticCode:"missing-job-markup"});
  });
  it("discovers canonical FINN job links and ignores navigation links", async () => {
    const search = readFileSync("tests/fixtures/finn/search.html", "utf8");
    const detail = readFileSync("tests/fixtures/finn/job.html", "utf8");
    const fetcher = vi.fn<typeof fetch>(async input => new Response(String(input).includes("/job/ad/") ? detail : search));
    const result = await createFinnAdapter().scan({ fetcher, now: () => new Date("2026-09-24T12:00:00.000Z") });
    expect(result.jobs.map(job => job.url)).toEqual(["https://www.finn.no/job/ad/462637858"]);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("does not claim success when search pages are unparseable", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => new Response("<html>changed</html>"));
    const result = await createFinnAdapter().scan({ fetcher, now: () => new Date("2026-09-24T12:00:00.000Z") });
    expect(result.status).toBe("partial");
  });
});
