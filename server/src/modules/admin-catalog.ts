import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { audit } from "../lib/audit.js";
import { invalidateCatalog } from "../lib/cache.js";
import { SYSTEM, many, one, tx, type Db } from "../lib/db.js";
import { badRequest, conflict, notFound } from "../lib/errors.js";
import { registerTranslations } from "../lib/i18n.js";
import { loadTree } from "../lib/taxonomy.js";
import { actorOf, parse, requireStaff } from "../http.js";

// The store's browse catalog: staff decide which categories, brands, series and models exist,
// what they're called in each language, their order, and which ones buyers see.

type Child = "brands" | "series" | "models";
const TABLE: Record<Child, string> = { brands: "catalog_brands", series: "catalog_series", models: "catalog_models" };
// The column pointing at the level above, and the table of the level above.
const PARENT: Record<Child, { column: string; table: string; key: string }> = {
  brands: { column: "category", table: "catalog_categories", key: "key" },
  series: { column: "brand_id", table: "catalog_brands", key: "id" },
  models: { column: "series_id", table: "catalog_series", key: "id" },
};
const CHILDREN: Record<Child, string | null> = { brands: "catalog_series", series: "catalog_models", models: null };

const level = z.enum(["categories", "brands", "series", "models"]);
const childLevel = z.enum(["brands", "series", "models"]);
const name = z.string().trim().min(1).max(80);
const label = z.string().trim().min(1).max(60);

const MSG = {
  taken: "That name is already used at this level.",
  notEmpty: "Move or delete what's inside first, or hide it instead.",
  inUse: "Listings use this model. Merge it into another model, or hide it instead.",
  wrongParent: "It can only move within the same category.",
  self: "Choose a different model to merge into.",
};
registerTranslations({
  [MSG.taken]: "هذا الاسم مستخدم في هذا المستوى.",
  [MSG.notEmpty]: "انقل ما بداخله أو احذفه أولاً، أو أخفِه بدلاً من ذلك.",
  [MSG.inUse]: "هناك إعلانات على هذا الطراز. ادمجه في طراز آخر، أو أخفِه بدلاً من ذلك.",
  [MSG.wrongParent]: "يمكن نقله داخل نفس الفئة فقط.",
  [MSG.self]: "اختر طرازاً آخر للدمج فيه.",
});

const uniqueViolation = (e: unknown) => (e as { code?: string }).code === "23505";

function staffAudit(req: FastifyRequest, action: string, targetType: string, targetId: string, details: Record<string, unknown> = {}) {
  return { actorId: req.user!.id, actorType: "staff" as const, action, targetType, targetId, details: { ...details, role: req.user!.staffRole }, ip: req.ip, requestId: req.id };
}

/** The category a brand, series or model belongs to, so moves stay inside it. */
async function categoryOf(db: Db, lvl: Child, id: string): Promise<string | null> {
  const sql = {
    brands: "SELECT category FROM catalog_brands WHERE id = $1",
    series: "SELECT b.category FROM catalog_series s JOIN catalog_brands b ON b.id = s.brand_id WHERE s.id = $1",
    models: "SELECT b.category FROM catalog_models m JOIN catalog_series s ON s.id = m.series_id JOIN catalog_brands b ON b.id = s.brand_id WHERE m.id = $1",
  }[lvl];
  return (await one(db, sql, [id]))?.category ?? null;
}

/** Brand of a series: a model's name must be unique within its brand, whichever series it sits in. */
async function modelNameTaken(db: Db, seriesId: string, modelName: string, exceptId: string | null) {
  return !!(await one(
    db,
    `SELECT 1 FROM catalog_models m JOIN catalog_series s ON s.id = m.series_id
     WHERE s.brand_id = (SELECT brand_id FROM catalog_series WHERE id = $1) AND lower(m.name) = lower($2) AND m.id IS DISTINCT FROM $3`,
    [seriesId, modelName, exceptId],
  ));
}

export async function adminCatalogRoutes(app: FastifyInstance) {
  app.get("/api/admin/catalog", async (req) => {
    requireStaff(req);
    return tx(actorOf(req), async (db) => {
      const usage = await many(
        db,
        `SELECT p.catalog_model_id AS id, count(DISTINCT p.id)::int AS products,
                count(l.id) FILTER (WHERE l.status = 'active')::int AS active_listings
         FROM products p LEFT JOIN listings l ON l.product_id = p.id
         WHERE p.catalog_model_id IS NOT NULL GROUP BY p.catalog_model_id`,
      );
      return { tree: await loadTree(db), usage: Object.fromEntries(usage.map((u) => [u.id, { products: u.products, activeListings: u.active_listings }])) };
    });
  });

  app.post("/api/admin/catalog/:level", async (req) => {
    requireStaff(req, ["admin"]);
    const { level: lvl } = parse(z.object({ level: childLevel }), req.params);
    const body = parse(
      z.object({ parentId: z.string().min(1).max(40), name, labelEn: label.optional(), labelAr: label.optional(), visible: z.boolean().default(true) }),
      req.body,
    );
    const p = PARENT[lvl];
    const id = await tx(actorOf(req), async (db) => {
      if (!(await one(db, `SELECT 1 FROM ${p.table} WHERE ${p.key} = $1`, [lvl === "brands" ? body.parentId : parse(z.uuid(), body.parentId)])))
        throw notFound();
      if (lvl === "models" && (await modelNameTaken(db, body.parentId, body.name, null))) throw conflict(MSG.taken);
      try {
        const row = await one(
          db,
          `INSERT INTO ${TABLE[lvl]} (${p.column}, name, label_en, label_ar, visible, position)
           VALUES ($1, $2, $3, $4, $5, (SELECT coalesce(max(position) + 1, 0) FROM ${TABLE[lvl]} WHERE ${p.column} = $1)) RETURNING id`,
          [body.parentId, body.name, body.labelEn ?? body.name, body.labelAr ?? body.labelEn ?? body.name, body.visible],
        );
        await audit(db, staffAudit(req, "admin.catalog.created", lvl, row.id, { name: body.name }));
        return row.id as string;
      } catch (e) {
        throw uniqueViolation(e) ? conflict(MSG.taken) : e;
      }
    });
    invalidateCatalog();
    return { id };
  });

  app.patch("/api/admin/catalog/:level/:id", async (req) => {
    requireStaff(req, ["admin"]);
    const { level: lvl, id } = parse(z.object({ level, id: z.string().min(1).max(40) }), req.params);
    const body = parse(
      z.object({
        name: name.optional(),
        labelEn: label.optional(),
        labelAr: label.optional(),
        visible: z.boolean().optional(),
        // Seen and deliberately left as it is (usually hidden).
        reviewed: z.literal(true).optional(),
        parentId: z.uuid().optional(),
      }),
      req.body,
    );
    await tx(actorOf(req), async (db) => {
      if (lvl === "categories") {
        if (body.name || body.parentId) throw badRequest("Categories can be renamed, reordered, shown or hidden.");
        const r = await db.query(
          `UPDATE catalog_categories SET label_en = coalesce($2, label_en), label_ar = coalesce($3, label_ar), visible = coalesce($4, visible), updated_at = now()
           WHERE key = $1`,
          [id, body.labelEn ?? null, body.labelAr ?? null, body.visible ?? null],
        );
        if (!r.rowCount) throw notFound();
      } else {
        parse(z.uuid(), id);
        const before = await one(db, `SELECT * FROM ${TABLE[lvl]} WHERE id = $1`, [id]);
        if (!before) throw notFound();
        let parent: string | null = null;
        if (body.parentId) {
          if (lvl === "brands") throw badRequest(MSG.wrongParent);
          const parentLevel = lvl === "series" ? "brands" : "series";
          if ((await categoryOf(db, parentLevel, body.parentId)) !== (await categoryOf(db, lvl, id))) throw badRequest(MSG.wrongParent);
          parent = body.parentId;
        }
        if (lvl === "models" && (body.name || parent) && (await modelNameTaken(db, parent ?? before.series_id, body.name ?? before.name, id)))
          throw conflict(MSG.taken);
        try {
          await db.query(
            `UPDATE ${TABLE[lvl]} SET name = coalesce($2, name), label_en = coalesce($3, label_en), label_ar = coalesce($4, label_ar),
               visible = coalesce($5, visible),
               needs_review = CASE WHEN $5 IS TRUE OR $6 THEN false ELSE needs_review END
               ${parent ? `, ${PARENT[lvl].column} = $7, position = (SELECT coalesce(max(position) + 1, 0) FROM ${TABLE[lvl]} WHERE ${PARENT[lvl].column} = $7)` : ""}
             WHERE id = $1`,
            [id, body.name ?? null, body.labelEn ?? null, body.labelAr ?? null, body.visible ?? null, !!body.reviewed, ...(parent ? [parent] : [])],
          );
        } catch (e) {
          throw uniqueViolation(e) ? conflict(MSG.taken) : e;
        }
      }
      await audit(db, staffAudit(req, "admin.catalog.updated", lvl, id, body));
    });
    invalidateCatalog();
    return { ok: true };
  });

  // Display order within one parent: the ids in the order staff want them.
  app.put("/api/admin/catalog/:level/order", async (req) => {
    requireStaff(req, ["admin"]);
    const { level: lvl } = parse(z.object({ level }), req.params);
    const { ids } = parse(z.object({ ids: z.array(z.string().min(1).max(40)).min(1).max(500) }), req.body);
    const table = lvl === "categories" ? "catalog_categories" : TABLE[lvl];
    const key = lvl === "categories" ? "key" : "id";
    if (lvl !== "categories") parse(z.array(z.uuid()), ids);
    await tx(actorOf(req), async (db) => {
      await db.query(`UPDATE ${table} t SET position = o.i - 1 FROM unnest($1::text[]) WITH ORDINALITY AS o(k, i) WHERE t.${key}::text = o.k`, [ids]);
      await audit(db, staffAudit(req, "admin.catalog.reordered", lvl, ids[0]!, { ids }));
    });
    invalidateCatalog();
    return { ok: true };
  });

  // Two entries for the same phone (a seller's spelling and the real one): keep one, move its products over.
  app.post("/api/admin/catalog/models/:id/merge", async (req) => {
    requireStaff(req, ["admin"]);
    const { id } = parse(z.object({ id: z.uuid() }), req.params);
    const { into } = parse(z.object({ into: z.uuid() }), req.body);
    if (id === into) throw badRequest(MSG.self);
    // Products only accept updates from the system role (RLS); the admin check above is the gate.
    await tx(SYSTEM, async (db) => {
      const [from, to] = [await categoryOf(db, "models", id), await categoryOf(db, "models", into)];
      if (!from || !to) throw notFound();
      if (from !== to) throw badRequest(MSG.wrongParent);
      const moved = await db.query("UPDATE products SET catalog_model_id = $2 WHERE catalog_model_id = $1", [id, into]);
      await db.query("DELETE FROM catalog_models WHERE id = $1", [id]);
      await audit(db, staffAudit(req, "admin.catalog.merged", "models", id, { into, products: moved.rowCount }));
    });
    invalidateCatalog();
    return { ok: true };
  });

  app.delete("/api/admin/catalog/:level/:id", async (req) => {
    requireStaff(req, ["admin"]);
    const { level: lvl, id } = parse(z.object({ level: childLevel, id: z.uuid() }), req.params);
    await tx(actorOf(req), async (db) => {
      const child = CHILDREN[lvl];
      if (child && (await one(db, `SELECT 1 FROM ${child} WHERE ${PARENT[lvl === "brands" ? "series" : "models"].column} = $1 LIMIT 1`, [id])))
        throw conflict(MSG.notEmpty);
      if (lvl === "models" && (await one(db, "SELECT 1 FROM products WHERE catalog_model_id = $1 LIMIT 1", [id]))) throw conflict(MSG.inUse);
      const r = await db.query(`DELETE FROM ${TABLE[lvl]} WHERE id = $1`, [id]);
      if (!r.rowCount) throw notFound();
      await audit(db, staffAudit(req, "admin.catalog.deleted", lvl, id));
    });
    invalidateCatalog();
    return { ok: true };
  });
}
