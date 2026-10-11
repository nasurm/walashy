// The browse catalog (category → brand → series → model), kept in the database and edited by staff.
// The store reads it for its tabs; publishing links each product to its model, suggesting unknown ones for review.

import { cached } from "./cache.js";
import { ANON, SYSTEM, many, one, tx, type Db } from "./db.js";
import { modelTree, shortModel, splitModel } from "./models.js";

export type Level = "categories" | "brands" | "series" | "models";
type Labels = { labelEn: string; labelAr: string };
type Flags = { position: number; visible: boolean; needsReview: boolean };
export type ModelNode = Labels & Flags & { id: string; name: string; seriesId: string };
export type SeriesNode = Labels & Flags & { id: string; name: string; brandId: string; models: ModelNode[] };
export type BrandNode = Labels & Flags & { id: string; name: string; category: string; series: SeriesNode[] };
export type CategoryNode = Labels & { key: string; position: number; visible: boolean; brands: BrandNode[] };

// Default Arabic names for brands a seller introduces: how Saudi buyers say them. Staff can change any of them.
const BRAND_AR: Record<string, string> = {
  apple: "آيفون", samsung: "سامسونج", google: "بكسل", xiaomi: "شاومي", huawei: "هواوي", oneplus: "ون بلس", honor: "هونر",
  oppo: "أوبو", vivo: "فيفو", realme: "ريلمي", nokia: "نوكيا", motorola: "موتورولا", sony: "سوني",
  lenovo: "لينوفو", dell: "ديل", hp: "إتش بي", asus: "أسوس", acer: "أيسر", microsoft: "مايكروسوفت", msi: "إم إس آي",
};

const flags = (r: any): Flags => ({ position: r.position, visible: r.visible, needsReview: r.needs_review });
const labels = (r: any): Labels => ({ labelEn: r.label_en, labelAr: r.label_ar });

export async function loadTree(db: Db): Promise<CategoryNode[]> {
  // One connection runs one query at a time, so these go in turn.
  const cats = await many(db, "SELECT * FROM catalog_categories ORDER BY position, key");
  const brands = await many(db, "SELECT * FROM catalog_brands ORDER BY position, name");
  const series = await many(db, "SELECT * FROM catalog_series ORDER BY position, name");
  const models = await many(db, "SELECT * FROM catalog_models ORDER BY position, name");
  const bySeries = new Map<string, ModelNode[]>();
  for (const m of models) {
    const list = bySeries.get(m.series_id) ?? [];
    list.push({ id: m.id, name: m.name, seriesId: m.series_id, ...labels(m), ...flags(m) });
    bySeries.set(m.series_id, list);
  }
  const byBrand = new Map<string, SeriesNode[]>();
  for (const s of series) {
    const list = byBrand.get(s.brand_id) ?? [];
    list.push({ id: s.id, name: s.name, brandId: s.brand_id, ...labels(s), ...flags(s), models: bySeries.get(s.id) ?? [] });
    byBrand.set(s.brand_id, list);
  }
  return cats.map((c) => ({
    key: c.key,
    ...labels(c),
    position: c.position,
    visible: c.visible,
    brands: brands.filter((b) => b.category === c.key).map((b) => ({ id: b.id, name: b.name, category: b.category, ...labels(b), ...flags(b), series: byBrand.get(b.id) ?? [] })),
  }));
}

/** The whole tree, shared by every request until staff change it (invalidateCatalog). */
export const catalogTree = () => cached("catalog-tree", 60_000, () => tx(ANON, loadTree));

/** Categories open for buying and selling, in display order. */
export const openCategories = async () => (await catalogTree()).filter((c) => c.visible).map((c) => c.key);

/**
 * Finds the catalog model for a brand and model name, creating what's missing.
 * "suggest" (a seller publishing): new entries are hidden and flagged for staff review.
 * "curate" (startup sync, seed): new entries are visible straight away.
 */
export async function resolveModel(db: Db, category: string, brand: string, model: string, mode: "suggest" | "curate"): Promise<string> {
  const visible = mode === "curate";
  const review = mode === "suggest";
  brand = brand.trim().replace(/\s+/g, " ");
  model = model.trim().replace(/\s+/g, " ");

  await db.query(
    `INSERT INTO catalog_brands (category, name, label_en, label_ar, position, visible, needs_review)
     VALUES ($1, $2, $2, $3, (SELECT coalesce(max(position) + 1, 0) FROM catalog_brands WHERE category = $1), $4, $5)
     ON CONFLICT (category, lower(name)) DO NOTHING`,
    [category, brand, BRAND_AR[brand.toLowerCase()] ?? brand, visible, review],
  );
  const b = await one(db, "SELECT id FROM catalog_brands WHERE category = $1 AND lower(name) = lower($2)", [category, brand]);

  // A model belongs to one brand, whichever series staff have moved it to.
  const known = await one(
    db,
    `SELECT m.id FROM catalog_models m JOIN catalog_series s ON s.id = m.series_id WHERE s.brand_id = $1 AND lower(m.name) = lower($2)`,
    [b.id, model],
  );
  if (known) return known.id;

  const seriesName = splitModel(model).series;
  await db.query(
    `INSERT INTO catalog_series (brand_id, name, label_en, label_ar, position, visible, needs_review)
     VALUES ($1, $2, $3, $3, (SELECT coalesce(max(position) + 1, 0) FROM catalog_series WHERE brand_id = $1), $4, $5)
     ON CONFLICT (brand_id, lower(name)) DO NOTHING`,
    [b.id, seriesName, shortModel(seriesName).slice(0, 60), visible, review],
  );
  const s = await one(db, "SELECT id FROM catalog_series WHERE brand_id = $1 AND lower(name) = lower($2)", [b.id, seriesName]);
  await db.query(
    `INSERT INTO catalog_models (series_id, name, label_en, label_ar, position, visible, needs_review)
     VALUES ($1, $2, $3, $3, (SELECT coalesce(max(position) + 1, 0) FROM catalog_models WHERE series_id = $1), $4, $5)
     ON CONFLICT (series_id, lower(name)) DO NOTHING`,
    [s.id, model, shortModel(model).slice(0, 60), visible, review],
  );
  return (await one(db, "SELECT id FROM catalog_models WHERE series_id = $1 AND lower(name) = lower($2)", [s.id, model])).id;
}

/**
 * Links products that predate the catalog (or were added outside the app) to it, in the order the store used to
 * show them: busiest brands first, newest series first, base model before Pro and Pro Max. Safe to run repeatedly.
 */
export async function syncCatalog() {
  return tx(SYSTEM, async (db) => {
    const rows = await many(
      db,
      `SELECT p.id, p.category, p.brand, p.model,
              (SELECT count(*)::int FROM listings l WHERE l.product_id = p.id AND l.status = 'active') AS n
       FROM products p WHERE p.catalog_model_id IS NULL`,
    );
    if (!rows.length) return 0;
    const brandTotals = new Map<string, number>();
    for (const r of rows) brandTotals.set(r.brand, (brandTotals.get(r.brand) ?? 0) + r.n);
    const order = new Map<string, number>();
    const trees = modelTree(rows.map((r) => ({ brand: r.brand, model: r.model, n: r.n })));
    trees.sort((a, b) => brandTotals.get(b.brand)! - brandTotals.get(a.brand)! || a.brand.localeCompare(b.brand));
    for (const t of trees) for (const s of t.series) for (const m of s.models) order.set(`${t.brand}\n${m.model}`, order.size);
    rows.sort((a, b) => order.get(`${a.brand}\n${a.model}`)! - order.get(`${b.brand}\n${b.model}`)!);
    for (const r of rows) {
      const modelId = await resolveModel(db, r.category, r.brand, r.model, "curate");
      await db.query("UPDATE products SET catalog_model_id = $2 WHERE id = $1", [r.id, modelId]);
    }
    // Entries added just now (created_at is the transaction's now()) show only if something is on sale under them,
    // so the store keeps the tabs it had; staff can show the rest whenever they like.
    await db.query(
      `UPDATE catalog_models m SET visible = false WHERE m.created_at = now() AND NOT EXISTS (
         SELECT 1 FROM products p JOIN listings l ON l.product_id = p.id WHERE p.catalog_model_id = m.id AND l.status = 'active')`,
    );
    await db.query(
      `UPDATE catalog_series s SET visible = false WHERE s.created_at = now() AND NOT EXISTS (SELECT 1 FROM catalog_models m WHERE m.series_id = s.id AND m.visible)`,
    );
    await db.query(
      `UPDATE catalog_brands b SET visible = false WHERE b.created_at = now() AND NOT EXISTS (SELECT 1 FROM catalog_series s WHERE s.brand_id = b.id AND s.visible)`,
    );
    return rows.length;
  });
}
