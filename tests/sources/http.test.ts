import { describe, expect, it, vi } from "vitest";
import { fetchSource } from "../../src/sources/http.js";

describe("safe source fetch", () => {
  it("accepts public content even when a footer includes CDN or contact-form scripts", async () => {
    const body = '<link href="//cdnjs.cloudflare.com/"><script>const config={"recaptchaAPI":"test"}</script><h1>Pipefitters</h1><a href="/job/">Pipefitter</a>';
    const response=await fetchSource({url:"https://example.test",fetcher:async()=>new Response(body),timeoutMs:1000});
    expect(response).toMatchObject({status:"success",body});
  });
  it.each([new Response("<title>Just a moment...</title><form id=challenge-form></form>"),
    new Response("Prove it",{ headers:{"cf-mitigated":"challenge"} }),new Response("Limit",{status:429}),
    new Response("<div class='g-recaptcha'></div>"),new Response("<h1>Verify you are human</h1>")])("does not retry or parse access gates",async page=>{
    const response=await fetchSource({url:"https://example.test",fetcher:async()=>page,timeoutMs:1000});
    expect(response).toMatchObject({status:"blocked",body:"",attempts:1});
  });
  it("retries one 503 and then succeeds", async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response("busy", { status: 503 }))
      .mockResolvedValueOnce(new Response("ok"));
    const response = await fetchSource({ url: "https://example.test", fetcher, timeoutMs: 50 });
    expect(response.status).toBe("success");
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("classifies a CAPTCHA page as blocked without retry loops", async () => {
    const fetcher = vi.fn(async () => new Response("Verify you are human", { status: 403 }));
    const response = await fetchSource({ url: "https://example.test", fetcher, timeoutMs: 50 });
    expect(response.status).toBe("blocked");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("retries a timeout only once and reports failure without throwing", async () => {
    const timeout = Object.assign(new Error("timed out"), { name: "TimeoutError" });
    const fetcher = vi.fn().mockRejectedValue(timeout);
    const response = await fetchSource({ url: "https://example.test", fetcher, timeoutMs: 5 });
    expect(response).toMatchObject({ status: "failed", diagnosticCode: "timeout" });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("sends transparent headers", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => new Response("ok"));
    await fetchSource({ url: "https://example.test", fetcher, timeoutMs: 50 });
    const headers = new Headers(fetcher.mock.calls[0]?.[1]?.headers);
    expect(headers.get("user-agent")).toMatch(/PIPE RADAR/i);
    expect(headers.get("accept")).toContain("text/html");
  });
});
