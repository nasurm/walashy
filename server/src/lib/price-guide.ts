import type { Db } from "./db.js";
import { many } from "./db.js";

// The price guide: what a phone in a given condition really goes for, from what the market shows.
//
// Samples are the asking prices of live listings of the same product and, weighted double, the prices
// buyers and sellers actually agreed in completed deals over the last 180 days. Every sample is moved to
// the target condition with the ratios below, then the guide is the weighted middle of the market
// (25th to 75th percentile, median as "typical"). With too few samples it falls back to the new price
// and says it's an estimate. Sellers see it while pricing; buyers see whether a price is fair.

/** Value of each condition relative to "good". */
const CONDITION_FACTOR: Record<string, number> = { new: 1.25, like_new: 1.12, good: 1, fair: 0.85, for_parts: 0.45 };
/** Without market data: share of the new price a phone in this condition usually fetches. */
const OF_NEW_PRICE: Record<string, number> = { new: 0.93, like_new: 0.74, good: 0.64, fair: 0.54, for_parts: 0.28 };
const DEAL_WEIGHT = 2;
const MIN_SAMPLES = 3;
const MIN_DEALS = 3;

export type PriceGuide = {
  lowCents: number;
  typicalCents: number;
  highCents: number;
  basis: { listings: number; deals: number; newPrice: boolean };
  confidence: "high" | "medium" | "low";
};
export type Verdict = "great" | "fair" | "high";

type Sample = { cents: number; condition: string; weight: number };
const round10 = (cents: number) => Math.max(1000, Math.round(cents / 1000) * 1000); // nearest 10 riyals

function weightedQuantile(sorted: Sample[], q: number): number {
  const total = sorted.reduce((n, s) => n + s.weight, 0);
  let acc = 0;
  for (const s of sorted) {
    acc += s.weight;
    if (acc / total >= q) return s.cents;
  }
  return sorted[sorted.length - 1].cents;
}

/** Pure part of the engine: samples (already for one product) → guide for the target condition. */
export function computeGuide(samples: Sample[], condition: string, newPriceCents: number | null): PriceGuide | null {
  const factor = CONDITION_FACTOR[condition] ?? 1;
  const adjusted = samples
    .filter((s) => s.cents > 0 && CONDITION_FACTOR[s.condition])
    .map((s) => ({ ...s, cents: Math.round((s.cents * factor) / CONDITION_FACTOR[s.condition]) }))
    .sort((a, b) => a.cents - b.cents);
  const listings = samples.filter((s) => s.weight === 1).length;
  const deals = samples.filter((s) => s.weight === DEAL_WEIGHT).length;
  if (adjusted.length >= MIN_SAMPLES) {
    const low = weightedQuantile(adjusted, 0.25);
    const typical = weightedQuantile(adjusted, 0.5);
    const high = weightedQuantile(adjusted, 0.75);
    return {
      lowCents: round10(low),
      typicalCents: round10(typical),
      // A band never narrower than ±4% of typical, so a few identical prices still leave room.
      highCents: Math.max(round10(high), round10(typical * 1.04)),
      basis: { listings, deals, newPrice: false },
      confidence: deals >= 3 || adjusted.length >= 8 ? "high" : "medium",
    };
  }
  if (newPriceCents) {
    const typical = newPriceCents * (OF_NEW_PRICE[condition] ?? 0.6);
    // Blend in the few market samples there are.
    const market = adjusted.length ? adjusted.reduce((n, s) => n + s.cents, 0) / adjusted.length : null;
    const mid = market ? (typical + market) / 2 : typical;
    return {
      lowCents: round10(mid * 0.9),
      typicalCents: round10(mid),
      highCents: round10(mid * 1.1),
      basis: { listings, deals, newPrice: true },
      confidence: "low",
    };
  }
  return null;
}

export function verdict(priceCents: number, g: PriceGuide | null): Verdict | null {
  if (!g || g.confidence === "low") return null;
  if (priceCents <= g.lowCents) return "great";
  if (priceCents <= g.highCents) return "fair";
  return "high";
}

/**
 * Guides for many (product, condition) pairs in two queries. `excludeListingId` keeps a listing's own price
 * out of its guide, so a seller isn't told their price is "typical" because it's the only one.
 */
export async function priceGuides(db: Db, keys: { productId: string; condition: string; excludeListingId?: string }[]) {
  const out = new Map<string, PriceGuide | null>();
  const productIds = [...new Set(keys.map((k) => k.productId).filter(Boolean))];
  if (!productIds.length) return out;
  const asks = await many(
    db,
    `SELECT id, product_id, price_cents, condition FROM listings
     WHERE product_id = ANY($1) AND status IN ('active', 'reserved') AND price_cents IS NOT NULL`,
    [productIds],
  );
  // Agreed prices are private to the two people, so they only count once a product has a few of them: a single
  // deal can never be read back from the guide. The function returns prices only, so any role can call it.
  const allDeals = await many(db, "SELECT product_id, price_cents, condition FROM app_completed_deal_prices($1)", [productIds]);
  const dealCount = new Map<string, number>();
  for (const d of allDeals) dealCount.set(d.product_id, (dealCount.get(d.product_id) ?? 0) + 1);
  const deals = allDeals.filter((d) => (dealCount.get(d.product_id) ?? 0) >= MIN_DEALS);
  const products = await many(db, "SELECT id, new_price_cents FROM products WHERE id = ANY($1)", [productIds]);
  const newPrice = new Map(products.map((p) => [p.id, p.new_price_cents as number | null]));
  for (const k of keys) {
    const key = guideKey(k.productId, k.condition, k.excludeListingId);
    if (out.has(key)) continue;
    const samples: Sample[] = [
      ...asks.filter((a) => a.product_id === k.productId && a.id !== k.excludeListingId).map((a) => ({ cents: a.price_cents, condition: a.condition, weight: 1 })),
      ...deals.filter((d) => d.product_id === k.productId).map((d) => ({ cents: d.price_cents, condition: d.condition, weight: DEAL_WEIGHT })),
    ];
    out.set(key, computeGuide(samples, k.condition, newPrice.get(k.productId) ?? null));
  }
  return out;
}

export const guideKey = (productId: string, condition: string, exclude?: string) => `${productId}:${condition}:${exclude ?? ""}`;

export async function priceGuide(db: Db, productId: string, condition: string, excludeListingId?: string) {
  return (await priceGuides(db, [{ productId, condition, excludeListingId }])).get(guideKey(productId, condition, excludeListingId)) ?? null;
}
