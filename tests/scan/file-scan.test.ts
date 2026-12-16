import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { SourceAdapter } from "../../src/sources/types.js";
import { runFileScan } from "../../src/scan/file-scan.js";

const directories: string[] = [];
afterEach(async () => Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true }))));

describe("GitHub Actions file scan", () => {
  it("writes a validated public snapshot for static hosting", async () => {
    const directory = await mkdtemp(join(tmpdir(), "pipe-radar-scan-"));
    directories.push(directory);
    const adapter: SourceAdapter = {
      id: "test", kind: "employer",
      async scan({ now }) {
        const timestamp = now().toISOString();
        return {
          sourceId: "test", sourceKind: "employer", status: "success", startedAt: timestamp, finishedAt: timestamp,
          jobs: [{ sourceId: "test", sourceJobId: "1", sourceKind: "employer", url: "https://example.test/job/1", title: "Pipefitter", company: "Yard AS", country: "Norway" }]
        };
      }
    };

    const outcome = await runFileScan({
      adapters: [adapter],
      paths: { statePath: join(directory, "scan-state.json"), publicPath: join(directory, "jobs.json") },
      now: () => new Date("2026-09-25T12:00:00.000Z"),
      context: { fetcher: fetch, env: {} }
    });

    const published = JSON.parse(await readFile(join(directory, "jobs.json"), "utf8"));
    expect(outcome.published).toBe(true);
    expect(published.jobs).toHaveLength(1);
    expect(published.jobs[0].company).toBe("Yard AS");
    const state = JSON.parse(await readFile(join(directory, "scan-state.json"), "utf8"));
    expect(state.snapshot.internal.lastSuccessfulScanJobCount).toBe(1);
    expect(published).not.toHaveProperty("internal");
    expect(published).not.toHaveProperty("report");
  });

  it("persists the accepted count across file scans and keeps diagnostics out of jobs.json", async () => {
    const directory = await mkdtemp(join(tmpdir(), "pipe-radar-scan-"));
    directories.push(directory);
    const paths = { statePath: join(directory, "scan-state.json"), publicPath: join(directory, "jobs.json") };
    const read = async (path: string) => JSON.parse(await readFile(path, "utf8"));
    const run = (at: string, count: number, status: "success" | "failed") => runFileScan({
      paths, now: () => new Date(at), context: { fetcher: fetch },
      adapters: [{
        id: "test", kind: "employer",
        async scan() {
          return {
            sourceId: "test", sourceKind: "employer", status, startedAt: at, finishedAt: at,
            http: { requests: 1, succeeded: Number(status === "success"), failed: Number(status === "failed") },
            diagnosticCode: status === "failed" ? "fixture-unavailable" : undefined,
            jobs: Array.from({ length: count }, (_, n) => ({
              sourceId: "test", sourceJobId: String(n), sourceKind: "employer" as const,
              url: `https://example.test/job/${n}`, title: "Pipefitter", company: "Yard AS", country: "Norway"
            }))
          };
        }
      }]
    });

    const acceptedAt = "2026-09-25T06:00:00.000Z";
    await run(acceptedAt, 14, "success");
    const initial = await read(paths.publicPath);
    await run("2026-09-25T12:00:00.000Z", 0, "failed");
    const failed = await read(paths.statePath);
    expect(failed.report).toMatchObject({
      outcome: "all-sources-unavailable",
      sources: [{ id: "test", status: "failed", diagnosticCode: "fixture-unavailable", http: { failed: 1 } }]
    });
    expect(failed.snapshot.internal.lastSuccessfulScanJobCount).toBe(14);

    await run("2026-09-25T18:00:00.000Z", 1, "success");
    const guarded = await read(paths.statePath);
    expect(guarded.report).toMatchObject({
      outcome: "suspicious-drop", sources: [{ id: "test", status: "success", http: { succeeded: 1 } }]
    });
    expect(guarded.snapshot.internal.lastSuccessfulScanJobCount).toBe(14);
    const publicFallback = await read(paths.publicPath);
    expect(publicFallback).toMatchObject({ status: "fallback", jobs: initial.jobs, lastSuccessfulScanAt: acceptedAt });
    expect(publicFallback).not.toHaveProperty("internal");
    expect(publicFallback).not.toHaveProperty("report");
    expect(publicFallback.sources[0]).not.toHaveProperty("http");

    await run("2026-09-26T00:00:00.000Z", 12, "success");
    expect((await read(paths.statePath)).snapshot.internal.lastSuccessfulScanJobCount).toBe(12);
    expect((await read(paths.publicPath)).status).toBe("fresh");
  });
});
