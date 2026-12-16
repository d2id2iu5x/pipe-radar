const LABELS = Object.freeze({
  fresh: "DANE AKTUALNE",
  partial: "DANE CZĘŚCIOWE",
  fallback: "KOPIA AWARYJNA",
  local: "TRYB LOKALNY"
});

const MAX_SCAN_AGE_MS = 24 * 60 * 60 * 1000;
const WARNING = "DANE WYMAGAJĄ PONOWNEJ WERYFIKACJI";

function scanFreshness(value, now) {
  if (value == null || value === "") return { timestamp: null, reason: "Brak daty ostatniego skutecznego skanu." };
  // Require an explicit time zone. Date.parse alone accepts ambiguous local
  // dates and normalizes impossible calendar days (for example February 30).
  const parts = typeof value === "string" && value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/);
  const timestamp = parts ? Date.parse(value) : NaN;
  const year = Number(parts?.[1]), month = Number(parts?.[2]), day = Number(parts?.[3]);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (!Number.isFinite(timestamp) || month < 1 || month > 12 || day < 1 || day > days[month - 1] || Number(parts?.[4]) > 23) {
    return { timestamp: null, reason: "Nieprawidłowa data ostatniego skutecznego skanu." };
  }
  if (timestamp > now) return { timestamp, reason: "Data ostatniego skutecznego skanu jest z przyszłości." };
  if (now - timestamp > MAX_SCAN_AGE_MS) return { timestamp, reason: "Ostatni skuteczny skan jest starszy niż 24 godziny." };
  return { timestamp, reason: null };
}

function sourceMode(meta, sources) {
  const mode = Object.hasOwn(LABELS, meta.mode) ? meta.mode : "local";
  if (mode === "local" || mode === "fallback") return mode;
  if (!sources.length) return "partial";
  if (!sources.some(source => source.status === "success" || source.status === "partial")) return "fallback";
  return mode === "partial" || sources.some(source => source.status !== "success") ? "partial" : "fresh";
}

const SOURCE_LABELS = Object.freeze({
  success: "Pełny wynik", partial: "Wynik częściowy", blocked: "Blokada", failed: "Błąd", disabled: "Wyłączone"
});
const SOURCE_NOTES = Object.freeze({
  authorization: "Brak dostępu do API NAV",
  limited: "Sprawdzono część katalogu",
  "no-match": "Brak dopasowań na sprawdzonych stronach",
  access: "Ograniczenie dostępu",
  layout: "Nie rozpoznano układu ogłoszeń",
  unavailable: "Nie udało się odczytać strony"
});

function groupSources(sources, generatedAt) {
  const groups = { dated: [], earlier: [], seed: [], uncertain: [] };
  const generated = scanFreshness(generatedAt, Infinity).timestamp;
  for (const source of sources) {
    const checked = scanFreshness(source.lastCheckedAt, Infinity).timestamp;
    if (typeof source.id === "string" && /^seed-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(source.id)) groups.seed.push(source);
    else if (typeof source.id !== "string" || !source.id.trim() || !Object.hasOwn(SOURCE_LABELS, source.status) ||
      checked === null) groups.uncertain.push(source);
    else if (generated !== null && checked < generated) groups.earlier.push(source);
    else groups.dated.push(source);
  }
  return groups;
}

function addSourceGroup(details, heading, rows, note) {
  if (!rows.length) return;
  const title = document.createElement("p");
  title.append(document.createTextNode(heading), document.createTextNode(" (" + rows.length + ")"));
  details.append(title);
  const counts = document.createElement("small");
  for (const [status, label] of Object.entries(SOURCE_LABELS)) {
    const count = rows.filter(source => source.status === status).length;
    if (!count) continue;
    if (counts.hasChildNodes()) counts.append(document.createTextNode(" · "));
    counts.append(document.createTextNode(label), document.createTextNode(" " + count));
  }
  if (counts.hasChildNodes()) details.append(counts);
  if (note) {
    const description = document.createElement("small");
    description.textContent = note;
    details.append(description);
  }
  const list = document.createElement("ul");
  for (const source of rows) {
    const item = document.createElement("li");
    const label = Object.hasOwn(SOURCE_LABELS, source.status) ? SOURCE_LABELS[source.status] : "Status nieznany";
    item.append(document.createTextNode(String(source.id ?? "—") + " · "), document.createTextNode(label), document.createTextNode(" · "));
    const time = scanFreshness(source.lastCheckedAt, Infinity).timestamp;
    if (time === null) item.append(document.createTextNode("Brak poprawnej daty"));
    else {
      const stamp = document.createElement("time");
      stamp.dateTime = source.lastCheckedAt;
      stamp.textContent = new Date(time).toISOString().replace("T", " ").slice(0, 19) + " UTC";
      item.append(stamp);
    }
    if (Number.isSafeInteger(source.observed) && source.observed >= 0) {
      item.append(document.createTextNode(" · "),document.createTextNode("Odczytane ogłoszenia"),document.createTextNode(" "+source.observed));
    }
    if (Object.hasOwn(SOURCE_NOTES,source.reason)) {
      item.append(document.createTextNode(" · "),document.createTextNode(SOURCE_NOTES[source.reason]));
    }
    list.append(item);
  }
  details.append(list);
}

export function renderDataStatus(meta, target, { now = Date.now() } = {}) {
  const freshness = scanFreshness(meta.lastSuccessfulScanAt, now);
  const sources = Array.isArray(meta.sources) ? meta.sources.filter(source => source && typeof source === "object") : [];
  const groups = groupSources(sources, meta.generatedAt);
  const mode = sourceMode(meta, [...groups.dated, ...groups.uncertain]);
  target.dataset.needsVerification = String(Boolean(freshness.reason));
  const badge = document.createElement("strong");
  badge.dataset.statusLabel = "";
  badge.textContent = freshness.reason ? WARNING : LABELS[mode];

  const timestamp = document.createElement("small");
  timestamp.textContent = freshness.timestamp !== null
    ? `Ostatni udany skan: ${new Date(freshness.timestamp).toLocaleString("pl-PL")}`
    : "Ostatni udany skan: brak poprawnej daty.";

  const explanation = document.createElement("small");
  if (freshness.reason) {
    // Never repeat DATA CURRENT below an age warning. Preserve the distinction
    // between partial sources, a retained remote copy and the embedded fallback.
    if (mode !== "fresh") explanation.append(document.createTextNode(LABELS[mode]), document.createTextNode(" · "));
    explanation.append(document.createTextNode(freshness.reason));
  }

  const details = document.createElement("details");
  details.open = target.querySelector("details")?.open ?? false;
  const summary = document.createElement("summary");
  summary.textContent = "Zapisane stany źródeł: " + sources.length;
  details.append(summary);
  const context = document.createElement("small");
  context.textContent = "Liczby dotyczą odczytów przed połączeniem duplikatów. Daty podano w UTC.";
  details.append(context);
  addSourceGroup(details, "Datowane zapisy źródeł", groups.dated);
  addSourceGroup(details, "Zapisy sprzed początku przebiegu", groups.earlier);
  addSourceGroup(details, "Import początkowy (seed-)", groups.seed,
    "To historyczne wpisy z importu. Skaner nie odpytuje ich osobno.");
  addSourceGroup(details, "Zapisy o niepełnych lub niespójnych danych", groups.uncertain);
  target.replaceChildren(badge, timestamp, ...(freshness.reason ? [explanation] : []), details);
}

// Recheck the displayed snapshot as time passes, without fetching or altering
// jobs. Focus/pageshow also cover sleeping laptops and suspended browser tabs.
export function createDataStatusView(target, { now = Date.now } = {}) {
  let meta, timer, previousSignature, disposed = false;
  function refresh() {
    clearTimeout(timer);
    if (!meta || disposed) return;
    const currentTime = now();
    const freshness = scanFreshness(meta.lastSuccessfulScanAt, currentTime);
    const signature = JSON.stringify([meta.mode, meta.generatedAt, meta.lastSuccessfulScanAt, meta.sources, freshness.reason]);
    if (signature !== previousSignature) {
      renderDataStatus(meta, target, { now: currentTime });
      previousSignature = signature;
    }
    const delay = freshness.reason || freshness.timestamp === null
      ? 60000 : Math.min(60000, MAX_SCAN_AGE_MS - (currentTime - freshness.timestamp) + 1);
    timer = setTimeout(refresh, delay);
  }
  window.addEventListener("focus", refresh);
  window.addEventListener("pageshow", refresh);
  document.addEventListener("visibilitychange", refresh);
  return {
    update(next) { meta = next; refresh(); },
    dispose() {
      disposed = true;
      clearTimeout(timer);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("pageshow", refresh);
      document.removeEventListener("visibilitychange", refresh);
    }
  };
}
