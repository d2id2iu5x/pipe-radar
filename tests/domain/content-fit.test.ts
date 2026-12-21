import { describe, expect, it } from "vitest";
import { calculateFit, type FitProfile } from "../../src/domain/fit.js";
import { normalizeJob } from "../../src/domain/normalize.js";
import type { RawJob } from "../../src/domain/types.js";

const at = "2026-12-21T15:11:12.097Z";
const job = (extra: Partial<RawJob> = {}) => normalizeJob({
  sourceId: "test", sourceJobId: "1", sourceKind: "portal", title: "Industrirørlegger",
  country: "NO", company: "Example", url: "https://example.test/1", ...extra
}, at);
const profile: FitProfile = { experience: 5, language: "english", rotation: "2/3", focus: "", skills: ["TIG"] };

describe("content FIT, December 2026", () => {
  it("uses a real description even if the scanner supplies no skills, tags or manual base", () => {
    const offer = job({ description: "Prefabrikasjon i verksted. Les isometriske tegninger." });
    expect(offer.legacyFit).toBeNull();
    expect(calculateFit(offer)).toMatchObject({ model: "content-v1", state: "scored", score: 70 });
    expect(calculateFit(job()).score).toBe(50);
    expect(offer.skills).toEqual([]);
    expect(offer.rotation.normalized).toBeNull();
  });
  it("distinguishes no evidence, a different occupation and explicit legacy zero", () => {
    const unknown = job({ title: "Piping", description: "Nie podano" });
    expect(calculateFit(unknown)).toMatchObject({ state: "unknown", score: null, adjustments: [] });
    expect(calculateFit(job({ title: "Senior Piping Engineer", description: "isometric drawings" })))
      .toMatchObject({ state: "mismatch", score: 0 });
    expect(calculateFit(job({ legacyFit: 0 }))).toMatchObject({ model: "legacy", score: 0 });
  });
  it("recognises the old non-seed default zero and preserves a recorded manual baseline", () => {
    const old = { ...job({ description: "TIG" }), legacyFit: 0, fit: { base: 0, raw: 0, score: 0, adjustments: [] } };
    expect(calculateFit(old, profile).score).toBe(60);
    expect(calculateFit({ ...old, sourceId: "seed-1" }).score).toBe(0);
    expect(calculateFit({ ...old, legacyFit: 78 })).toMatchObject({ model: "legacy", score: 78 });
    expect(calculateFit(job({ legacyFit: NaN })).score).toBe(50);
  });
  it.each([
    ["Monterzy rurociągów", "Izometrii, hydraulicznych, prefabrykacja i Ermeto"],
    ["Pipe fitter", "Isometric drawings, hydraulic fittings, prefabrication, Ermeto"],
    ["Industrirørlegger", "Isometriske tegninger, hydraulikk, prefabrikasjon og Ermeto"],
    ["Rörmontör", "Isometrier, hydrauliska kopplingar, prefabricering och Ermeto"]
  ])("counts each concept once for %s", (title, description) => {
    const fit = calculateFit(job({ title, description, tags: ["ermeto"], skills: ["izometria", "ERMetO"] }));
    expect(fit.score).toBe(90);
    expect(fit.adjustments.reduce((sum, item) => sum + item.points, fit.base)).toBe(fit.raw);
  });
  it("uses profile priorities, matches words and ignores boilerplate, ISO standards and duplicate aliases", () => {
    const offer = job({ description: "ISO 9001. Stigende. Consulting & engineering to prefabrication & installation." });
    expect(calculateFit(offer).score).toBe(50);
    expect(calculateFit(offer, profile).score).toBe(50);
    const custom = { ...profile, skills: ["TIG", "tig", "", "hydraulika", "hydraulics"] };
    expect(calculateFit(job({ description: "TIG, TIG, hydraulic systems." }), custom).score).toBe(70);
  });
  it("does not mistake location, a contract, a preference or an alternative for a requirement", () => {
    for (const description of ["Norwegian coast, norwegian contract", "norweska umowa o pracę",
      "Norwegian preferred", "Norwegian not required", "Norsk er ikke et krav", "Norsk er en fordel"]) {
      expect(calculateFit(job({ description })).score).toBe(50);
    }
    expect(calculateFit(job({ description: "Gode norskkunnskaper eller gode engelskkunnskaper" })).score).toBe(55);
    expect(calculateFit(job({ description: "Norwegian or English required" })).score).toBe(55);
    expect(calculateFit(job({ description: "Norwegian required" }))).toMatchObject({ state: "mismatch", score: 35 });
  });
  it("penalises stated minimum experience only when it exceeds the profile", () => {
    expect(calculateFit(job({ description: "Minimum 7 years of experience" }), profile).score).toBe(38);
    expect(calculateFit(job({ description: "Minimum 3 lata doświadczenia" }), profile).score).toBe(55);
    expect(calculateFit(job({ description: "Contract for 7 years" }), profile).score).toBe(50);
  });
  it("uses explicit rotations only when requested, respects alternatives, units, conflicts and source priority", () => {
    const score = (description: string, extra: Partial<RawJob> = {}) => calculateFit(job({ description, ...extra }), profile).score;
    expect(score("Support 24/7. Date 2/3/2027. Pipe 4/2.")).toBe(50);
    expect(score("14/21-rotasjon 14/28-rotasjon")).toBe(55);
    expect(score("rotacja 4/2")).toBe(42);
    expect(score("Rotacja 4/2 lub 2/3")).toBe(55);
    expect(score("rotacja 24/7")).toBe(50);
    expect(score("4 weeks on / 2 weeks off rotation")).toBe(42);
    expect(score("rotacja 4/2", { rotation: "2/3" })).toBe(55);
    expect(score("rotacja 4/2", { conflicts: ["rotation"] })).toBe(50);
    expect(calculateFit(job({ description: "rotacja 4/2" })).score).toBe(50);
  });
  it("ignores explicit negatives but distinguishes a joint language requirement from an alternative", () => {
    expect(calculateFit(job({ description: "No Norwegian required. No TIG experience required." }), profile).score).toBe(50);
    expect(calculateFit(job({ description: "Norwegian and English are required" })).score).toBe(35);
    expect(calculateFit(job({ description: "Nie jest wymagany język norweski" })).score).toBe(50);
    expect(calculateFit(job({ description: "Norsk er et krav" }), { ...profile, language: "norwegian" }).score).toBe(55);
    expect(calculateFit(job({ description: "English required" }), { ...profile, language: "basic" }).score).toBe(43);
  });
  it("keeps structured minimum experience and tags usable without an imported description", () => {
    expect(calculateFit(job({ skills: "minimum 7 lat", tags: ["TIG"] }), profile).score).toBe(48);
    expect(calculateFit(job({ title: "Piping", description: "Rotacja 6/2" }), profile))
      .toMatchObject({ state: "mismatch", raw: -8, score: 0 });
  });
  it("is deterministic, bounded and never adds another adjustment to a stored result", () => {
    const offer = job({ title: "Shipyard Pipefitter", description: "TIG duplex welding Ermeto English required. Minimum 2 years of experience.", rotation: "2/3" });
    const p: FitProfile = { ...profile, focus: "shipyard", skills: ["TIG", "duplex", "welding", "ermeto"] };
    const fit = calculateFit(offer, p);
    expect(fit).toMatchObject({ raw: 110, score: 100 });
    expect(calculateFit({ ...offer, fit }, p)).toEqual(fit);
    expect(offer.description).toContain("TIG");
  });
});
