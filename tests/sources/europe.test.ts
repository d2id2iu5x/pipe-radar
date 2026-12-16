import { describe, expect, it, vi } from "vitest";
import { createJobtechAdapter } from "../../src/sources/jobtech.js";
import { createEuropeanPageAdapters, robotsAllows, silverhandDetail } from "../../src/sources/europe-pages.js";
import { extractJobPostings } from "../../src/sources/jsonld.js";
const now = () => new Date("2026-09-30T00:00:00Z");
it("reads Silverhand's labelled wages separately from the allowance, only on an open job detail", () => {
  const field=(k:string,v:string)=>'<div class="job-sum-up__item-content"><p>'+v+'</p><span>'+k+'</span></div>';
  const html='<body class="single-job"><main><h1>Monter rur</h1><div class="job-item__button"><a>Aplikuj</a></div>'+
    '<section class="entry-content">Numer referencyjny oferty: 987<ul><li>Montaż</li></ul></section>'+
    field("dieta","200 NOK / dzień")+field("stawka","300 NOK brutto / godzinę")+field("lokalizacja","Oslo, Norwegia")+field("zakwaterowanie","opłacone")+"</main></body>";
  const url="https://silverhand.eu/job/fixture/";
  expect(silverhandDetail(html,url)).toMatchObject([{sourceJobId:"987",country:"Norwegia",rate:"300 NOK brutto / godzinę",housing:"opłacone"}]);
  expect(silverhandDetail(html.replace("stawka","premia"),url)[0]?.rate).toBeUndefined();
  for(const closed of [html.replace("Aplikuj","Oferta wygasła"),html.replace("Montaż","Rekrutacja zakończona"),html.replace("987","")]) expect(silverhandDetail(closed,url)).toEqual([]);
  expect(silverhandDetail(html,"https://silverhand.eu/oferty-pracy/")).toEqual([]);
});
const hit = {id:"1",headline:"Industrirörmontör",webpage_url:"https://arbetsformedlingen.se/platsbanken/annonser/1",description:{text:"Industrial piping"},employer:{name:"Test AB"},workplace_address:{country_code:"SE",city:"Malmö"}};
describe("European sources", () => {
  it("imports and deduplicates JobTech results without inventing commercial terms", async () => {
    const fetcher=vi.fn<typeof fetch>(async () => new Response(JSON.stringify({hits:[hit],total:{value:1}})));
    const result=await createJobtechAdapter().scan({fetcher,now});
    expect(result.status).toBe("success");expect(result.jobs).toHaveLength(1);
    expect(result.jobs[0]).toMatchObject({country:"SE",company:"Test AB"});expect(result.jobs[0]!.rate).toBeUndefined();
  });
  it("preserves an unknown country, rather than assuming all API jobs are Swedish", async () => {
    const fetcher=vi.fn<typeof fetch>(async () => new Response(JSON.stringify({hits:[{...hit,workplace_address:{}}],total:{value:1}})));
    expect((await createJobtechAdapter().scan({fetcher,now})).jobs[0]!.country).toBe("Nie podano");
  });
  it("ignores job locations outside Europe", async () => {
    const fetcher=vi.fn<typeof fetch>(async () => new Response(JSON.stringify({hits:[{...hit,workplace_address:{country_code:"US"}}],total:{value:1}})));
    expect((await createJobtechAdapter().scan({fetcher,now})).jobs).toEqual([]);
  });
  it("does not mark truncated pagination as a complete successful scan", async () => {
    const fetcher=vi.fn<typeof fetch>(async () => new Response(JSON.stringify({hits:[hit],total:{value:301}})));
    expect((await createJobtechAdapter().scan({fetcher,now,maxPages:1})).status).toBe("partial");
  });
  it("does not turn invalid API responses into successful empty scans", async () => {
    const fetcher=vi.fn<typeof fetch>(async () => new Response('{"message":"maintenance"}'));
    expect((await createJobtechAdapter().scan({fetcher,now})).status).toBe("failed");
  });
  it("honours a source blocking access", async () => {
    const fetcher=vi.fn<typeof fetch>(async () => new Response("Forbidden",{status:403}));
    expect(await createJobtechAdapter().scan({fetcher,now})).toMatchObject({status:"blocked",jobs:[]});
  });
  it("respects robots longest-match rules and allow on ties", () => {
    const robots="User-agent: *\nDisallow: /search\nAllow: /search/public\nDisallow: /private*";
    expect(robotsAllows(robots,"https://example.test/search?q=a")).toBe(false);
    expect(robotsAllows(robots,"https://example.test/search/public")).toBe(true);
    expect(robotsAllows(robots,"https://example.test/private/1")).toBe(false);
    expect(robotsAllows(robots,"https://example.test/job/1")).toBe(true);
  });
  it("never visits roots disallowed by robots", async () => {
    const fetcher=vi.fn<typeof fetch>(async () => new Response("User-agent: *\nDisallow: /"));
    expect(await createEuropeanPageAdapters()[0]!.scan({fetcher,now})).toMatchObject({status:"blocked",jobs:[]});
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("parses European JobPosting pay without turning monthly wages into hourly pay", () => {
    const data={'@type':'JobPosting',title:'Rohrschlosser',hiringOrganization:{name:'Test GmbH'},jobLocation:{address:{addressCountry:'DE',addressLocality:'Hamburg'}},baseSalary:{currency:'EUR',value:{value:4200,unitText:'MONTH'}}};
    const jobs=extractJobPostings('<script type="application/ld+json">'+JSON.stringify(data)+'</script>',"https://example.test/job/1");
    expect(jobs[0]).toMatchObject({rate:"4200 EUR/month",country:"DE"});
  });
  it("reports capped career-page discovery as partial and deduplicates links", async () => {
    const ad={'@type':'JobPosting',title:'Rohrschlosser',hiringOrganization:{name:'Test GmbH'},jobLocation:{address:{addressCountry:'DE'}}};
    const html='<script type="application/ld+json">'+JSON.stringify(ad)+'</script>';
    const fetcher=vi.fn<typeof fetch>(async input => new Response(String(input).endsWith('robots.txt')?'User-agent: *\nAllow: /':String(input).includes('/job/1')?html:'<a href="/job/1">Rohrschlosser</a>'));
    const result=await createEuropeanPageAdapters()[0]!.scan({fetcher,now});
    expect(result.status).toBe('partial');expect(result.jobs).toHaveLength(1);
    expect(fetcher.mock.calls.map(([url]) => new URL(String(url)).searchParams.get("q"))).toEqual(expect.arrayContaining(["Rohrleitungsbauer","instrumentatie"]));
    expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith("/job/1"))).toHaveLength(1);
  });
});
