import { describe, expect, it } from "vitest";
import { runScan } from "../../src/scan/run-scan.js";
import { normalizeJob } from "../../src/domain/normalize.js";
import type { LifecycleState } from "../../src/domain/lifecycle.js";
import type { Snapshot } from "../../src/domain/types.js";
import type { SnapshotStore } from "../../src/storage/blob-store.js";
import type { SourceAdapter } from "../../src/sources/types.js";

const now = "2026-09-24T12:00:00.000Z";
const rawJob = {
  sourceId: "ok", sourceJobId: "pipe-42", sourceKind: "employer" as const,
  url: "https://example.test/jobs/pipe-42", title: "Industrial Pipefitter",
  company: "Example AS", country: "Norway", description: "shipyard piping"
};
const previousSnapshot: Snapshot = {
  schemaVersion: "2.4", generatedAt: "2026-09-24T06:00:00.000Z",
  lastSuccessfulScanAt: "2026-09-24T06:00:00.000Z", status: "fresh",
  jobs: [normalizeJob(rawJob, "2026-09-24T06:00:00.000Z")],
  sources: [{ id: "ok", kind: "employer", status: "success", lastCheckedAt: "2026-09-24T06:00:00.000Z" }]
};

class MemoryStore implements SnapshotStore {
  latest: Snapshot | null = previousSnapshot;
  previous: Snapshot | null = null;
  report: unknown;
  lifecycle: LifecycleState = { jobs: Object.fromEntries(previousSnapshot.jobs.map(job => [job.id, job])), audit: {} };
  async getLatest() { return this.latest; }
  async getPrevious() { return this.previous; }
  async getLifecycle() { return this.lifecycle; }
  async publish(snapshot: Snapshot, lifecycle: LifecycleState, report?: unknown) {
    this.previous = this.latest;
    this.latest = snapshot;
    this.lifecycle = lifecycle;
    this.report = report;
  }
  async acquireLock() { return { owner: "test", release: async () => undefined }; }
}

const adapter = (id: string, status: "success" | "failed", jobs = status === "success" ? [rawJob] : []): SourceAdapter => ({
  id, kind: id === "ok" ? "employer" : "portal",
  async scan() { return { sourceId: id, sourceKind: this.kind, status, jobs, startedAt: now, finishedAt: now, diagnosticCode: status === "failed" ? "fixture-failure" : undefined }; }
});

const offers = (count: number) => Array.from({ length: count }, (_, n) => ({
  ...rawJob, sourceJobId: String(n), url: `https://example.test/jobs/${n}`
}));

it("keeps historical imports distinct from failed adapter runs, including fallback", async () => {
  const store=new MemoryStore();
  const seed=normalizeJob({...rawJob,sourceId:"seed-old",sourceJobId:"1"},previousSnapshot.generatedAt);
  store.lifecycle.jobs[seed.id]=seed;
  for (const status of ["success","failed"] as const) {
    const outcome=await runScan({adapters:[adapter("ok",status)],store,now:()=>new Date(now),context:{fetcher:fetch}});
    expect(outcome.snapshot.status).toBe(status==="success"?"fresh":"fallback");
    expect(outcome.snapshot.sources.find(s=>s.id==="seed-old")).toMatchObject({status:"disabled",lastCheckedAt:previousSnapshot.generatedAt});
    expect(outcome.snapshot.sources[0]?.observed).toBe(status==="success"?1:undefined);
  }
});

it("does not expire an unchanged NAV job after three empty delta pages", async () => {
  const store=new MemoryStore();
  const nav=normalizeJob({...rawJob,sourceId:"nav",sourceJobId:"2"},previousSnapshot.generatedAt);
  store.lifecycle.jobs[nav.id]=nav;
  for(let i=0;i<3;i++) await runScan({adapters:[adapter("nav","success",[])],store,now:()=>new Date(now),context:{fetcher:fetch}});
  expect(store.lifecycle.jobs[nav.id]?.missingSuccessfulScans).toBe(0);
});

it("respects an explicit withdrawal even during a suspicious drop", async () => {
  const store=new MemoryStore();
  const nav=normalizeJob({...rawJob,sourceId:"nav",sourceJobId:"3"},previousSnapshot.generatedAt);
  store.latest={...previousSnapshot,jobs:[...previousSnapshot.jobs,nav],internal:{lastSuccessfulScanJobCount:20}};
  store.lifecycle.jobs[nav.id]=nav;
  const feed:SourceAdapter={id:"nav",kind:"official-api",async scan(){return {sourceId:"nav",sourceKind:"official-api",
    status:"success", startedAt:now,finishedAt:now,jobs:[],inactiveIds:["nav:3"]}}};
  const outcome=await runScan({adapters:[feed],store,now:()=>new Date(now),context:{fetcher:fetch}});
  expect(outcome.reason).toBe("suspicious-drop");
  expect(outcome.snapshot.jobs).toEqual(previousSnapshot.jobs);
  expect(store.lifecycle.jobs[nav.id]).toBeUndefined();
});

// Older snapshots retained both historical listings and the most recent observations.
function legacyStore(observed: number, status: Snapshot["status"] = "fallback") {
  const store = new MemoryStore();
  const jobs = offers(69).map((job, n) =>
    normalizeJob(job, n < observed ? previousSnapshot.lastSuccessfulScanAt : "2026-09-10T00:00:00.000Z"));
  store.latest = { ...previousSnapshot, jobs, status,
    generatedAt: status === "fallback" ? "2026-09-24T09:00:00.000Z" : previousSnapshot.generatedAt };
  store.lifecycle = { jobs: Object.fromEntries(jobs.map(job => [job.id, job])), audit: {} };
  return store;
}

function scan(store: MemoryStore, jobs: typeof rawJob[], at = now) {
  return runScan({ store, adapters: [adapter("ok", "success", jobs), adapter("down", "failed")],
    now: () => new Date(at), context: { fetcher: fetch } });
}

describe("drop guard compares distinct observations in accepted scans", () => {
  it.each(["partial", "fallback"] as const)("migrates a legacy %s with 14 observations among 69 retained jobs", async status => {
    const store = legacyStore(14, status);
    const { snapshot, reason } = await scan(store, offers(12));
    expect(reason).toBeUndefined();
    expect(snapshot.status).toBe("partial");
    expect(snapshot.jobs).toHaveLength(69);
    expect(snapshot.jobs.filter(job => job.lastSeenAt === now)).toHaveLength(12);
    expect(snapshot.lastSuccessfulScanAt).toBe(now);
    expect(snapshot.internal?.lastSuccessfulScanJobCount).toBe(12);
  });

  it("holds the original baseline and job dates through repeated drops until a recovery", async () => {
    const store = legacyStore(14);
    const before = structuredClone(store.latest!);
    const lifecycle = structuredClone(store.lifecycle);
    for (const [at, count] of [[now, 0], ["2026-09-24T15:00:00.000Z", 1]] as const) {
      const { snapshot, reason } = await scan(store, offers(count), at);
      expect(reason).toBe("suspicious-drop");
      expect(snapshot.status).toBe("fallback");
      expect(snapshot.generatedAt).toBe(at);
      expect(snapshot.lastSuccessfulScanAt).toBe(before.lastSuccessfulScanAt);
      expect(snapshot.internal?.lastSuccessfulScanJobCount).toBe(14);
      expect(snapshot.jobs).toEqual(before.jobs);
      expect(store.lifecycle).toEqual(lifecycle);
      expect(store.report).toMatchObject({
        outcome: "suspicious-drop",
        sources: [{ id: "ok", status: "success" }, { id: "down", status: "failed", diagnosticCode: "fixture-failure" }]
      });
    }
    const recovered = await scan(store, offers(12), "2026-09-24T18:00:00.000Z");
    expect(recovered.reason).toBeUndefined();
    expect(recovered.snapshot.internal?.lastSuccessfulScanJobCount).toBe(12);
    expect(recovered.snapshot.lastSuccessfulScanAt).toBe("2026-09-24T18:00:00.000Z");
  });

  it("deduplicates before applying the 20% threshold and storing a new count", async () => {
    const store = legacyStore(14);
    expect((await scan(store, [...offers(2), ...offers(2)])).reason).toBe("suspicious-drop");
    const accepted = await scan(store, [...offers(3), ...offers(3)]);
    expect(accepted.reason).toBeUndefined();
    expect(accepted.snapshot.internal?.lastSuccessfulScanJobCount).toBe(3);
  });

  it.each([0, 9])("allows an empty result from a small legacy scan of %i jobs", async count => {
    const store = legacyStore(count);
    const result = await scan(store, []);
    expect(result.reason).toBeUndefined();
    expect(result.snapshot.internal?.lastSuccessfulScanJobCount).toBe(0);
    expect(result.snapshot.lastSuccessfulScanAt).toBe(now);
  });

  it("starts guarding at 10 and accepts exactly 20%", async () => {
    const store = legacyStore(10);
    expect((await scan(store, offers(1))).reason).toBe("suspicious-drop");
    expect((await scan(store, offers(2))).reason).toBeUndefined();
  });

  it("honours an explicit zero instead of recomputing it from matching timestamps", async () => {
    const store = legacyStore(14);
    store.latest!.internal = { lastSuccessfulScanJobCount: 0 };
    expect((await scan(store, offers(1))).reason).toBeUndefined();
  });

  it.each([-1, 0.5, "12", null])("recovers the observation count if stored metadata is invalid (%s)", async value => {
    const store = legacyStore(14);
    store.latest!.internal = { lastSuccessfulScanJobCount: value };
    const { reason, snapshot } = await scan(store, offers(1));
    expect(reason).toBe("suspicious-drop");
    expect(snapshot.internal?.lastSuccessfulScanJobCount).toBe(14);
  });
});

describe("scan pipeline", () => {
  it("publishes a valid partial snapshot when one source fails", async () => {
    const store = new MemoryStore();
    const outcome = await runScan({ adapters: [adapter("ok", "success"), adapter("down", "failed")], store, now: () => new Date(now), context: { fetcher: fetch } });
    expect(outcome.published).toBe(true);
    expect(outcome.snapshot.status).toBe("partial");
    expect(await store.getLatest()).toEqual(outcome.snapshot);
  });

  it("publishes a fallback status while retaining jobs when every source fails", async () => {
    const store = new MemoryStore();
    const outcome = await runScan({ adapters: [adapter("down", "failed")], store, now: () => new Date(now), context: { fetcher: fetch } });
    expect(outcome.published).toBe(true);
    expect((await store.getLatest())?.status).toBe("fallback");
    expect(outcome.snapshot.jobs).toEqual(previousSnapshot.jobs);
    expect(outcome.snapshot.lastSuccessfulScanAt).toBe(previousSnapshot.lastSuccessfulScanAt);
  });

  it("recovers a degraded first snapshot from the bundled baseline before merging live results", async () => {
    const store = new MemoryStore();
    const baselineJobs = Array.from({ length: 13 }, (_, index) => normalizeJob({
      ...rawJob,
      sourceId: `seed-${index}`,
      sourceJobId: `seed-${index}`,
      url: `https://example.test/jobs/seed-${index}`,
      title: `Industrial Pipefitter ${index}`
    }, "2026-09-15T00:00:00.000Z"));
    const recoverySnapshot: Snapshot = {
      schemaVersion: "2.4",
      generatedAt: "2026-09-15T00:00:00.000Z",
      lastSuccessfulScanAt: "2026-09-15T00:00:00.000Z",
      status: "fallback",
      jobs: baselineJobs,
      sources: baselineJobs.map(job => ({ id: job.sourceId, kind: job.sourceKind, status: "success", lastCheckedAt: "2026-09-15T00:00:00.000Z" }))
    };

    const outcome = await runScan({
      adapters: [adapter("ok", "success")],
      store,
      now: () => new Date(now),
      context: { fetcher: fetch },
      recoverySnapshot
    });

    expect(outcome.snapshot.jobs.length).toBeGreaterThanOrEqual(13);
    expect(outcome.snapshot.jobs.some(job => job.sourceJobId === "seed-12")).toBe(true);
  });
});

it("scores both new observations and retained pre-model zeros without advancing old dates", async () => {
  const store = new MemoryStore();
  const prior = normalizeJob({ ...rawJob, sourceId: "old", description: "Ermeto" }, previousSnapshot.generatedAt);
  prior.legacyFit = 0;
  prior.fit = { base: 0, adjustments: [], raw: 0, score: 0 };
  prior.status = "active";
  store.lifecycle.jobs[prior.id] = prior;
  const observed = { ...rawJob, description: "Hydraulic fittings and prefabrication" };
  const outcome = await runScan({ adapters: [adapter("ok", "success", [observed])], store,
    now: () => new Date(now), context: { fetcher: fetch } });
  expect(outcome.snapshot.jobs.find(j => j.id === "ok:pipe-42")?.fit.score).toBe(70);
  const old = outcome.snapshot.jobs.find(j => j.id === prior.id);
  expect(old).toMatchObject({ status: "active", lastVerifiedAt: prior.lastVerifiedAt,
    lastSeenAt: prior.lastSeenAt, legacyFit: null, fit: { score: 60, model: "content-v1" } });
  expect(store.lifecycle.jobs[prior.id]).toEqual(old);
  expect(prior.fit.score).toBe(0);
  expect(prior.legacyFit).toBe(0);
});
