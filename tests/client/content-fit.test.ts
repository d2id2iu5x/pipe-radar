import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { contentFit } from "../../src/domain/content-fit.js";
import { calculateFit } from "../../src/domain/fit.js";
import { normalizeJob } from "../../src/domain/normalize.js";
import { pipeRadarStaticFiles } from "../../src/build/static-site.js";

it("shares content scoring, handles old zeros, distinguishes unknown from 0 and never adds the saved score", () => {
  const html = readFileSync("index.html", "utf8");
  expect(html).toContain("import { contentFit } from './src/domain/content-fit.js'");
  expect(pipeRadarStaticFiles(".").map(x => x.target)).toContain("src/domain/content-fit.js");
  localStorage.clear();
  document.documentElement.innerHTML = html;
  window.eval([...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).join("\n"));
  const app = window as any;
  app.PIPE_RADAR_APP.contentFit = contentFit;
  const make = (id: string, title: string, description = "") => normalizeJob({
    sourceId: "qa", sourceJobId: id, sourceKind: "portal", title, company: "Example", country: "NO",
    url: "https://example.test/" + id, description
  }, "2026-12-21T15:11:12.097Z");
  const old = { ...make("1", "Pipefitter", "Ermeto, hydraulics. Minimum 7 years of experience."),
    legacyFit: 0, fit: { base: 0, raw: 0, score: 0, adjustments: [] } };
  const scored = make("2", "Pipefitter", "Prefabrication and isometric drawings");
  scored.fit = calculateFit(scored);
  const unknown = make("3", "Piping");
  const mismatch = make("4", "Senior Piping Engineer");
  const jobs = [unknown, mismatch, old, scored];
  app.PIPE_RADAR_APP.applyRemote({ mode: "partial", jobs });
  const cards = () => [...document.querySelectorAll("#grid .card")];
  const scores = () => cards().map(card => card.querySelector(".fit")?.firstChild?.textContent);
  expect(scores()).toEqual(["—", "0", "58", "70"]);
  expect(cards()[0]?.textContent).toContain("Brak danych do oceny FIT");
  expect(cards()[1]?.textContent).toContain("Inna rola zawodowa");
  expect(cards()[2]?.textContent).not.toContain("Ręczna baza");
  expect(document.getElementById("topFit")?.textContent).toBe("70/100");
  app.sortFit();
  expect(scores()).toEqual(["70", "58", "0", "—"]);
  app.sortFit();
  expect(scores()).toEqual(["0", "58", "70", "—"]);
  app.compareTop3();
  expect(document.querySelectorAll("[data-compare-id]")).toHaveLength(1);
  (document.getElementById("minFit") as HTMLSelectElement).value = "60";
  app.render();
  expect(scores()).toEqual(["70"]);
  app.resetFilters();
  app.PIPE_RADAR_APP.applyRemote({ mode: "partial", jobs: [unknown] });
  expect(document.getElementById("best")?.textContent).toBe("—");
  expect(document.getElementById("topFit")?.textContent).toBe("—");
  expect(app.fitBreakdown(app.toLegacyRemoteJob(old), {
    experience: 9, language: "english", rotation: "", focus: "", skills: "Ermeto"
  }).score).toBe(65);
  expect(old.fit.score).toBe(0);
});
