// @ts-check
import { foldEuropean } from "./europe.js";

/** @typedef {import("./types.js").Job} Job */
/** @typedef {import("./types.js").FitBreakdown} Fit */
/** @typedef {import("./fit.js").FitProfile} Profile */

// Award role points only for a trade title. "Piping" alone also occurs in office and supervisory roles.
const fitter = /\b(?:pipe[ -]?fitters?|monter(?:zy|ow)? (?:rur\b|rurociag)|(?:(?:industri[ -]?)?rormontor|industri[ -]?rorlegger)|(?:klein)?rohr(?:schlosser|leitungsbauer|monteur|vorrichter)|instrumentatie fitter|pijp(?:en)?fitter|vamzdynu montuotoj|tuyauteur|tubista|tubero)/;
const otherRole = /\b(?:piping (?:design )?engineer|(?:senior)?ingenior piping|piping (?:\w+ ){0,4}supervisor)\b/;
const concepts = new Map([
  ["izometria", /\b(?:izometr|isometr)/],
  ["ermeto", /\bermeto\b/],
  ["hydraulika", /\b(?:hydraul|hidraulin)/],
  ["prefabrykacja", /\b(?:(?:ror)?pre[ -]?fab|vorfertig|isankstin\w* gaminim)/]
]);

/** @param {string} text @param {string[]} priorities */
function skillsIn(text, priorities) {
  const hits = new Set();
  const words = " " + text.replace(/[^\p{L}\p{N}]+/gu, " ") + " ";
  for (const skill of priorities) {
    const term = foldEuropean(skill).replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    if (!term) continue;
    const concept = [...concepts].find(([, pattern]) => pattern.test(term));
    if (concept ? concept[1].test(text) : words.includes(" " + term + " ")) hits.add(concept?.[0] ?? term);
    if (hits.size === 4) break;
  }
  return [...hits];
}

/** @param {Job} job @param {string} text @param {string} preference */
function rotationPoints(job, text, preference) {
  if (!preference || job.conflicts?.includes("rotation")) return 0;
  const field = foldEuropean(job.rotation?.raw);
  const known = field && !/^(?:nie podano|unknown|not specified|n\/a)$/.test(field);
  const pairs = [];
  const source = known ? field : text;
  for (const match of source.matchAll(/(?<![\d/])\b([1-9]\d?)\s*\/\s*([1-9]\d?)\b(?!\/)/g)) {
    const before = source.slice(Math.max(0, match.index - 25), match.index);
    const after = source.slice(match.index + match[0].length);
    if (match[1] === "24" && match[2] === "7") continue;
    const alternative = pairs.length > 0 && /\d\s*\/\s*\d{1,2}\s*(?:lub|or|eller|,)\s*$/.test(before);
    if (known || alternative || /rota(?:cj|sj|t)\w*[\s:-]*$/.test(before) || /^[\s-]*rota(?:cj|sj|t)/.test(after))
      pairs.push(match[1] + "/" + match[2]);
  }
  // Work/off phrases must use the same units on both sides.
  for (const m of source.matchAll(/\b([1-9]\d?)\s+(weeks?|tygodni\w*|veckor|savaites)\s+(?:on|pracy|pa|darbo)\s*\/\s*([1-9]\d?)\s+\2\s+(?:off|woln\w*|av|poilsio)\b/g))
    pairs.push(m[1] + "/" + m[3]);
  if (!pairs.length) return 0;
  // Accept exact weekly schedules and their representation in days, not arbitrary ratios.
  const [a, b] = preference.split("/").map(Number);
  return pairs.includes(preference) || (a && b && pairs.includes((a * 7) + "/" + (b * 7))) ? 5 : -8;
}

/** @param {string} text @param {Profile["language"]} language */
function languagePoints(text, language) {
  // Exclude explicit negatives before matching bare requirements, e.g. "not required".
  text = text.replace(/\b(?:nie jest wymagany (?:jezyk )?norweski|(?:norwegian|english) (?:is )?not required|no (?:norwegian|english) required|norsk er ikke et krav)\b/g, " ");
  const either = /\b(?:norwegian or english|english or norwegian|norsk(?:kunnskaper|\/nordisk)?[,]? eller (?:gode? )?engelsk(?:kunnskaper)?|norweski lub angielski|angielski lub norweski)\b/.test(text);
  const norwegian = /\b(?:(?:norwegian|norwegian and english) (?:is |are )?(?:mandatory|required)|must (?:speak|know) norwegian|ma beherske norsk|ma kunne norsk|norsk er et krav|wymagany (?:jezyk )?norweski|jezyk norweski (?:jest )?wymagany)\b/.test(text);
  const english = /\b(?:english (?:is )?required|must speak english|znajomosc jezyka angielskiego|engelsk (?:er et krav|minimum))/.test(text);
  if (!either && norwegian) return language === "norwegian" ? 5 : -15;
  if (either && /(?:english or norwegian|norwegian or english) (?:will be an advantage|preferred|is a plus)/.test(text)) return 0;
  if (either || english) return language === "basic" ? (either && !english ? 0 : -7) : 5;
  return 0;
}

/**
 * Return null only for a manual baseline. A content result with score:null means
 * no recognised evidence. Old v2.4 non-seed zeroes predate the model marker.
 * @param {Job} job @param {Profile} profile @returns {Fit | null}
 */
export function contentFit(job, profile) {
  if (Number.isFinite(job.legacyFit) && (job.legacyFit !== 0 || job.fit?.model === "legacy" || job.sourceId?.startsWith("seed-")))
    return null;
  const title = foldEuropean(job.title);
  const description = foldEuropean(job.description)
    .replace(/consulting & engineering to prefabrication & installation/g, "");
  const text = [title, description, foldEuropean(job.skills?.join(" ")), foldEuropean(job.tags?.join(" "))].join(". ");
  /** @type {Fit["adjustments"]} */
  const adjustments = [];
  /** @param {string} label @param {number} points */
  function add(label, points) { if (points) adjustments.push({ label, points }); }

  if (fitter.test(title)) add("Stanowisko monterskie", 50);
  else if (otherRole.test(title)) {
    return { model: "content-v1", state: "mismatch", base: 0, raw: 0, score: 0,
      adjustments: [{ label: "Inna rola zawodowa", points: 0 }] };
  }
  const skillText = text.replace(/\b(?:no \w+ (?:experience )?required|\w+ (?:experience )?(?:is )?not required|bez (?:wymogu )?izometri\w*)\b/g, " ");
  for (const skill of skillsIn(skillText, profile.skills)) add(skill, 10);
  const requirement = text.match(/\b(?:min\.?|minimum|at least|minst)\s*(\d{1,2})\s*(?:lat(?:a)?|years?(?: of)?|ars?)\s+(?:doswiadczeni\w*|experience|erfaring)\b/);
  const structured = job.skills?.join(" ").match(/\b(?:min\.?|minimum)\s*(\d{1,2})\s*lat(?:a)?\b/i);
  const years = structured?.[1] ?? requirement?.[1];
  if (years) add("Minimalny staż", profile.experience >= Number(years) ? 5 : -12);
  add("Preferowana rotacja", rotationPoints(job, text, profile.rotation));
  if (profile.focus) {
    const shipyard = /\b(?:stoczni|shipyard|shipbuilding|verft|varvs|laivu statykl)/.test(text);
    const industrial = /\b(?:przemys|industri|aquaculture|oczyszcz)/.test(text);
    if (shipyard || industrial) add("Środowisko pracy", (profile.focus === "shipyard" ? shipyard : industrial) ? 5 : -4);
  }
  add("Język pracy", languagePoints(text, profile.language));
  const raw = adjustments.reduce((sum, item) => sum + item.points, 0);
  const state = !adjustments.length ? "unknown" : adjustments.some(item => item.points < 0) ? "mismatch" : "scored";
  return { model: "content-v1", state, base: 0, adjustments, raw,
    score: state === "unknown" ? null : Math.max(0, Math.min(100, raw)) };
}
