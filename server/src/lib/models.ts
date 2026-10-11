// Groups model names into series and versions for the browse filter:
// "iPhone 16 Pro Max" → series "iPhone 16", version "Pro Max"; "Galaxy S24" → series "Galaxy S24", base version.
// Derived from the names, so a new model needs no configuration.

// Longest first, so "Pro Max" wins over "Max" and "Pro".
export const MODEL_VERSIONS = ["Pro Max", "Pro+", "Pro", "Plus", "Ultra", "Max", "mini", "FE", "Lite", "Neo"];
// Display order within a series, after the base model.
const VERSION_ORDER = ["mini", "Lite", "Neo", "FE", "Plus", "Pro", "Pro+", "Max", "Pro Max", "Ultra"];
// Product-line words that every model of a brand starts with; dropped from short labels ("iPhone 16" → "16").
const LINE_PREFIX = /^(iPhone|Galaxy|Pixel|OnePlus|Xiaomi|MacBook)\s+/i;

export type ModelParts = { series: string; version: string | null };

export function splitModel(model: string): ModelParts {
  const m = model.trim().replace(/\s+/g, " ");
  for (const v of MODEL_VERSIONS) {
    const suffix = " " + v;
    if (m.length > suffix.length && m.toLowerCase().endsWith(suffix.toLowerCase())) {
      return { series: m.slice(0, -suffix.length), version: m.slice(-v.length) };
    }
  }
  return { series: m, version: null };
}

/** "iPhone 16 Pro Max" → "16 Pro Max", "Galaxy S24" → "S24", "Redmi Note 13" stays. */
export const shortModel = (name: string) => name.replace(LINE_PREFIX, "");

/** Newest first within a family: "iPhone 16" before "iPhone 15"; families ordered by how many listings they have. */
function seriesKey(series: string) {
  // The generation is the last number in the name: "Redmi Note 13" → 13, "Z Flip5" → 5.
  const plain = series.replace(/\(.*?\)/g, "").trim();
  const last = plain.match(/\d+(?!.*\d)/);
  if (!last) return { family: plain, num: -1 };
  return { family: plain.slice(0, last.index) + "#" + plain.slice(last.index! + last[0].length), num: Number(last[0]) };
}

export type SeriesFacet = {
  series: string;
  label: string;
  count: number;
  models: { model: string; label: string; version: string | null; count: number }[];
};
export type BrandModelsFacet = { brand: string; series: SeriesFacet[] };

/** Builds brand → series → model counts from (brand, model, count) rows. */
export function modelTree(rows: { brand: string; model: string; n: number }[]): BrandModelsFacet[] {
  const brands = new Map<string, Map<string, SeriesFacet>>();
  for (const r of rows) {
    const { series, version } = splitModel(r.model);
    const bySeries = brands.get(r.brand) ?? new Map<string, SeriesFacet>();
    brands.set(r.brand, bySeries);
    const s = bySeries.get(series) ?? { series, label: shortModel(series), count: 0, models: [] };
    bySeries.set(series, s);
    s.count += r.n;
    s.models.push({ model: r.model, label: shortModel(r.model), version, count: r.n });
  }
  return [...brands].map(([brand, bySeries]) => {
    const all = [...bySeries.values()];
    const familyCount = new Map<string, number>();
    for (const s of all) familyCount.set(seriesKey(s.series).family, (familyCount.get(seriesKey(s.series).family) ?? 0) + s.count);
    all.sort((a, b) => {
      const ka = seriesKey(a.series);
      const kb = seriesKey(b.series);
      if (ka.family !== kb.family) return familyCount.get(kb.family)! - familyCount.get(ka.family)! || ka.family.localeCompare(kb.family);
      return kb.num - ka.num || a.series.localeCompare(b.series);
    });
    // Base model first, then versions in the usual order (Plus, Pro, Pro Max…).
    const rank = (v: string | null) => (v === null ? -1 : VERSION_ORDER.indexOf(v));
    for (const s of all) s.models.sort((a, b) => rank(a.version) - rank(b.version) || a.model.localeCompare(b.model));
    return { brand, series: all };
  });
}
