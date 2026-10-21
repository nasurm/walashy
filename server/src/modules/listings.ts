import type { FastifyInstance, FastifyRequest } from "fastify";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ALL_FIELDS } from "../adapters/ai/types.js";
import { looksLikeIdentifier } from "../adapters/ai/redaction.js";
import { signMediaUrl, storage } from "../adapters/storage/index.js";
import { config } from "../config.js";
import { audit } from "../lib/audit.js";
import { invalidateCatalog } from "../lib/cache.js";
import { encrypt, lookupHash, sha256 } from "../lib/crypto.js";
import { parseImei } from "../lib/imei.js";
import { normalizeDigits } from "../lib/text.js";
import { many, one, tx, type Db } from "../lib/db.js";
import { syncListingStatus } from "./deals.js";
import { AppError, badRequest, conflict, notFound } from "../lib/errors.js";
import { normaliseForOcr, processPhoto } from "../lib/images.js";
import { enqueue } from "../lib/jobs.js";
import { getSetting } from "../lib/settings.js";
import { priceGuide } from "../lib/price-guide.js";
import { rateLimit } from "../lib/ratelimit.js";
import { actorOf, idParam, noStore, parse, requireUser } from "../http.js";
import {
  CONDITIONS,
  DAMAGE_VIEW,
  PHOTO_VIEWS,
  buildTitle,
  mediaView,
  missingViews,
  productSlug,
  specQuestions,
  storageGb,
  type Category,
  type Specs,
} from "./listing-rules.js";
import { openCategories, resolveModel } from "../lib/taxonomy.js";
import { findDevice, libraryPriceCents, matchColor } from "../lib/device-library.js";

const ownedListing = async (db: Db, id: string, userId: string) => {
  const l = await one(db, "SELECT * FROM listings WHERE id = $1 AND seller_id = $2 AND status <> 'removed' FOR UPDATE", [id, userId]);
  if (!l) throw notFound("Listing not found.");
  return l;
};

/** Everything the seller's editor needs: draft, photos, what's missing, questions, AI status. */
export async function sellerListingView(db: Db, id: string) {
  const l = await one(db, "SELECT * FROM listings WHERE id = $1", [id]);
  if (!l) throw notFound("Listing not found.");
  const media = await many(db, "SELECT * FROM media WHERE listing_id = $1 ORDER BY position, created_at", [id]);
  const ai = await one(
    db,
    "SELECT id, status, provider, error, redactions, result, created_at, finished_at FROM ai_extractions WHERE listing_id = $1 ORDER BY created_at DESC LIMIT 1",
    [id],
  );
  const category = l.category as Category;
  const photos = media.filter((m) => m.kind === "photo");
  const missing = missingViews(category, photos, l.condition, l.defects);
  const questions = specQuestions(category, l.specs);
  // The price guide for what the seller is listing; a draft has no product yet, so it's looked up by its specs.
  const productId =
    l.product_id ??
    (l.specs.brand?.value && l.specs.model?.value
      ? (await one(db, "SELECT id FROM products WHERE slug = $1", [productSlug(category, l.specs.brand.value, l.specs.model.value, storageGb(l.specs.storage?.value))]))?.id
      : null);
  const guide = productId ? await priceGuide(db, productId, l.condition ?? "good", l.id) : null;
  return {
    id: l.id,
    status: l.status,
    mode: l.listing_mode,
    category,
    title: l.title || buildTitle(category, l.specs),
    specs: l.specs as Specs,
    condition: l.condition,
    defects: l.defects,
    accessories: l.accessories,
    description: l.description,
    priceCents: l.price_cents,
    negotiable: l.negotiable,
    priceGuide: guide,
    currency: l.currency,
    quantityTotal: l.quantity_total,
    quantityAvailable: l.quantity_available,
    city: l.city,
    pickupAvailable: l.pickup_available,
    deliveryAvailable: l.delivery_available,
    deliveryFeeCents: l.delivery_fee_cents,
    deliveryDays: l.delivery_days,
    moderationNote: l.moderation_note,
    imeiLast4: l.imei_last4,
    warranty: warrantyView(l),
    photos: photos.map((m) => mediaView(m, true)),
    aboutImage: media.filter((m) => m.kind === "about").map((m) => mediaView(m, true))[0] ?? null,
    photoSteps: [...PHOTO_VIEWS[category], DAMAGE_VIEW],
    missingViews: missing,
    questions,
    ai: ai && { id: ai.id, status: ai.status, provider: ai.provider, error: ai.error, redactions: ai.redactions, notes: ai.result?.notes ?? [] },
    publishedAt: l.published_at,
    expiresAt: l.expires_at,
    bumpedAt: l.bumped_at,
  };
}

/** YYYY-MM-DD in the server's time zone; node-postgres reads date columns as local midnight, so this round-trips. */
const localDate = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** A listing's warranty as buyers see it; a maker's warranty that has run out counts as none. */
export function warrantyView(l: { warranty: string; warranty_until: string | Date | null; warranty_months: number | null }) {
  if (l.warranty === "seller" && l.warranty_months) return { type: "seller" as const, months: l.warranty_months, until: null };
  if (l.warranty === "manufacturer" && l.warranty_until) {
    const until = typeof l.warranty_until === "string" ? l.warranty_until.slice(0, 10) : localDate(l.warranty_until);
    if (until >= localDate(new Date())) return { type: "manufacturer" as const, until, months: null };
  }
  return null;
}

export type ReadyProblem = { code: string; field?: string; view?: string; value?: string; message: string };

/** What still blocks publishing. Codes are stable so the app can phrase them in Arabic or English. */
function readiness(view: Awaited<ReturnType<typeof sellerListingView>>): ReadyProblem[] {
  const problems: ReadyProblem[] = [];
  for (const q of view.questions)
    problems.push({ code: q.reason === "missing" ? "spec_missing" : "spec_unconfirmed", field: q.field, value: view.specs[q.field]?.value, message: q.question });
  if (!view.condition) problems.push({ code: "condition_missing", message: "Choose the condition." });
  if (!view.priceCents) problems.push({ code: "price_missing", message: "Set your asking price." });
  if (!view.city) problems.push({ code: "city_missing", message: "Add your city." });
  if (!view.pickupAvailable && !view.deliveryAvailable) problems.push({ code: "fulfillment_missing", message: "Offer pickup, delivery, or both." });
  for (const v of view.missingViews) problems.push({ code: "photo_missing", view: v.view, message: `Add a photo: ${v.label.toLowerCase()}.` });
  const color = view.specs.color?.value;
  const device = color && findDevice(view.category, view.specs.brand?.value ?? "", view.specs.model?.value ?? "");
  if (device && device.colors.length && !matchColor(device, color))
    problems.push({ code: "spec_color", field: "color", value: color, message: `Choose one of the colours the ${device.name} comes in.` });
  return problems;
}

const specPatch = z.record(z.string(), z.union([z.string().trim().max(80), z.object({ confirm: z.literal(true) })]));

const listingPatch = z
  .object({
    specs: specPatch,
    condition: z.enum(CONDITIONS),
    defects: z.string().trim().max(1000),
    accessories: z.array(z.string().trim().min(1).max(60)).max(15),
    description: z.string().trim().max(2000),
    priceCents: z.number().int().min(100).max(100_000_000),
    quantity: z.number().int().min(1).max(10_000),
    city: z.string().trim().min(2).max(60),
    pickupAvailable: z.boolean(),
    deliveryAvailable: z.boolean(),
    deliveryFeeCents: z.number().int().min(0).max(10_000_00),
    deliveryDays: z.number().int().min(0).max(60),
    // The phone's IMEI (dial *#06#). Stored encrypted; buyers see only that one is recorded. null removes it.
    imei: z.string().trim().max(40).nullable(),
    warranty: z.discriminatedUnion("type", [
      z.object({ type: z.literal("none") }),
      z.object({ type: z.literal("manufacturer"), until: z.iso.date() }),
      z.object({ type: z.literal("seller"), months: z.number().int().min(1).max(24) }),
    ]),
    negotiable: z.boolean(),
  })
  .partial();

/** When a published listing stops being shown unless it's renewed or bumped. */
export const expiryFromNow = () => new Date(Date.now() + config.LISTING_DAYS * 86_400_000);

export async function listingRoutes(app: FastifyInstance) {
  app.post("/api/listings", async (req, reply) => {
    noStore(reply);
    const u = requireUser(req);
    const body = parse(z.object({ category: z.enum(["phone", "laptop"]), mode: z.enum(["manual", "ai"]) }), req.body);
    if (!(await openCategories()).includes(body.category)) throw badRequest(`${body.category === "laptop" ? "Laptops" : "Phones"} can't be listed right now.`);
    await rateLimit([{ key: `listing:create:${u.id}:1h`, max: 30, windowSec: 3600 }]);
    const row = await tx(actorOf(req), async (db) => {
      const city = (await one(db, "SELECT city FROM users WHERE id = $1", [u.id]))?.city ?? "";
      return one(
        db,
        `INSERT INTO listings (seller_id, category, listing_mode, currency, city) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [u.id, body.category, body.mode, config.CURRENCY, city],
      );
    });
    return { id: row.id };
  });

  app.get("/api/listings/mine", async (req, reply) => {
    noStore(reply);
    const u = requireUser(req);
    return tx(actorOf(req), async (db) => {
      const rows = await many(
        db,
        `SELECT l.id, l.status, l.category, l.title, l.specs, l.price_cents, l.currency, l.quantity_available, l.quantity_total,
                l.created_at, l.published_at, l.expires_at,
                (SELECT m.id FROM media m WHERE m.listing_id = l.id AND m.kind = 'photo' ORDER BY m.position, m.created_at LIMIT 1) AS cover_id
         FROM listings l WHERE l.seller_id = $1 AND l.status <> 'removed' ORDER BY l.created_at DESC`,
        [u.id],
      );
      return {
        listings: rows.map((r) => ({
          id: r.id,
          status: r.status,
          category: r.category,
          title: r.title || buildTitle(r.category, r.specs) || `New ${r.category} listing`,
          priceCents: r.price_cents,
          currency: r.currency,
          quantityAvailable: r.quantity_available,
          quantityTotal: r.quantity_total,
          expiresAt: r.expires_at,
          coverUrl: r.cover_id ? signMediaUrl(r.cover_id, "thumb") : null,
          // What it is, so the sell form can offer "list another one of these" in one tap.
          device: r.specs?.brand?.value && r.specs?.model?.value ? { brand: r.specs.brand.value, model: r.specs.model.value } : null,
          createdAt: r.created_at,
        })),
      };
    });
  });

  app.get("/api/listings/:id/edit", async (req, reply) => {
    noStore(reply);
    const u = requireUser(req);
    const { id } = parse(idParam, req.params);
    return tx(actorOf(req), async (db) => {
      await ownedListing(db, id, u.id);
      const view = await sellerListingView(db, id);
      return { ...view, readyProblems: readiness(view) };
    });
  });

  app.patch("/api/listings/:id", async (req, reply) => {
    noStore(reply);
    const u = requireUser(req);
    const { id } = parse(idParam, req.params);
    const body = parse(listingPatch, req.body);
    return tx(actorOf(req), async (db) => {
      const l = await ownedListing(db, id, u.id);
      const specs: Specs = { ...l.specs };
      if (body.specs) {
        for (const [key, v] of Object.entries(body.specs)) {
          if (!ALL_FIELDS.includes(key)) throw badRequest(`Unknown field: ${key}`);
          const locked = l.status !== "draft" && ["brand", "model", "storage"].includes(key);
          if (typeof v === "object") {
            if (specs[key]) specs[key] = { ...specs[key], confirmed: true };
            continue;
          }
          if (locked && v !== specs[key]?.value)
            throw conflict("Brand, model and storage can't change after publishing. Create a new listing instead.");
          if (looksLikeIdentifier(v)) throw badRequest("Don't include IMEI, serial numbers or contact details. Buyers never need them.");
          if (!v) delete specs[key];
          else specs[key] = { value: v, source: "seller", confirmed: true };
        }
      }
      // A colour must be one the maker sells this model in (when the device library lists them); stored by its English name.
      if (typeof body.specs?.color === "string" && specs.color?.value) {
        const device = findDevice(l.category, specs.brand?.value ?? "", specs.model?.value ?? "");
        if (device?.colors.length) {
          const c = matchColor(device, specs.color.value);
          if (!c) throw badRequest(`The ${device.name} comes in ${device.colors.map((x) => x.en).join(", ")}. Choose one of these.`);
          specs.color = { ...specs.color, value: c.en };
        }
      }
      if (body.warranty) {
        const w = body.warranty;
        if (w.type === "manufacturer" && w.until < localDate(new Date())) throw badRequest("That warranty has already ended.");
        await db.query("UPDATE listings SET warranty = $2, warranty_until = $3, warranty_months = $4 WHERE id = $1", [
          id, w.type, w.type === "manufacturer" ? w.until : null, w.type === "seller" ? w.months : null,
        ]);
      }
      if (body.imei !== undefined) {
        if (body.imei === null || body.imei === "") {
          await db.query("UPDATE listings SET imei_enc = NULL, imei_hash = NULL, imei_last4 = NULL WHERE id = $1", [id]);
        } else {
          const imei = parseImei(body.imei);
          if (!imei) throw badRequest("This IMEI isn't valid. Dial *#06# on the phone to see it: 15 digits.");
          const hash = lookupHash(`imei:${imei}`);
          // The same phone can't be on sale by two sellers at once; staff are told when someone tries.
          const clash = await one(
            db,
            "SELECT 1 FROM listings WHERE imei_hash = $1 AND seller_id <> $2 AND status IN ('active', 'paused', 'sold_out', 'draft') LIMIT 1",
            [hash, u.id],
          );
          if (clash) {
            await audit(db, { actorId: u.id, actorType: "user", action: "listing.imei_clash", targetType: "listing", targetId: id, ip: req.ip, requestId: req.id });
            throw conflict("Another seller has listed a phone with this IMEI. If it's yours, contact support.");
          }
          await db.query("UPDATE listings SET imei_enc = $2, imei_hash = $3, imei_last4 = $4 WHERE id = $1", [id, encrypt(imei), hash, imei.slice(-4)]);
        }
      }
      for (const t of [body.description, body.defects]) {
        if (t && /\d{14,17}/.test(normalizeDigits(t).replace(/[\s-]/g, "")))
          throw badRequest("Remove IMEI or serial numbers from the text. Buyers never need them.");
      }
      let qtyAvailable = l.quantity_available;
      let qtyTotal = l.quantity_total;
      if (body.quantity !== undefined) {
        const sold = l.quantity_total - l.quantity_available; // reserved or sold units
        if (body.quantity < sold) throw conflict(`${sold} unit(s) are already sold or reserved; quantity can't go below that.`);
        qtyTotal = body.quantity;
        qtyAvailable = body.quantity - sold;
      }
      const status = l.status === "sold_out" && qtyAvailable > 0 ? "active" : l.status;
      // A lower price on a live listing is remembered ("was X") and people who saved it hear about it, but only from
      // a price that stood for a day: raising it and dropping straight back isn't a price drop.
      const live = ["active", "reserved"].includes(l.status);
      const changedAgo = l.price_changed_at ? Date.now() - new Date(l.price_changed_at).getTime() : Infinity;
      const inDrop = !!l.previous_price_cents && l.previous_price_cents > l.price_cents && changedAgo < 14 * 86_400_000;
      const priceDrop = live && body.priceCents !== undefined && l.price_cents && body.priceCents < l.price_cents && (changedAgo > 86_400_000 || inDrop);
      const priceRise = body.priceCents !== undefined && l.price_cents && body.priceCents > l.price_cents;
      // Dropping again within a drop keeps the original "was" price.
      const wasCents = priceDrop ? (inDrop ? l.previous_price_cents : l.price_cents) : null;
      await db.query(
        `UPDATE listings SET specs = $2, condition = coalesce($3, condition), defects = coalesce($4, defects),
           accessories = coalesce($5, accessories), description = coalesce($6, description), price_cents = coalesce($7, price_cents),
           quantity_total = $8, quantity_available = $9, city = coalesce($10, city), pickup_available = coalesce($11, pickup_available),
           delivery_available = coalesce($12, delivery_available), delivery_fee_cents = coalesce($13, delivery_fee_cents),
           delivery_days = coalesce($14, delivery_days), title = $15, status = $16, negotiable = coalesce($17, negotiable),
           previous_price_cents = CASE WHEN $18 THEN $20::int WHEN $19 THEN NULL ELSE previous_price_cents END,
           price_changed_at = CASE WHEN $18 OR $19 THEN now() ELSE price_changed_at END,
           version = version + 1, updated_at = now()
         WHERE id = $1`,
        [
          id, specs, body.condition ?? null, body.defects ?? null, body.accessories ?? null, body.description ?? null,
          body.priceCents ?? null, qtyTotal, qtyAvailable, body.city ?? null, body.pickupAvailable ?? null,
          body.deliveryAvailable ?? null, body.deliveryFeeCents ?? null, body.deliveryDays ?? null,
          buildTitle(l.category, specs), status, body.negotiable ?? null, !!priceDrop, !!priceRise, wasCents,
        ],
      );
      // Quantity changes can free or exhaust stock: the status follows (see app_listing_sync).
      if (["active", "reserved", "sold_out"].includes(status)) await syncListingStatus(db, id);
      if (priceDrop) await enqueue(db, "alerts.price_drop", { listingId: id, wasCents }, { dedupeKey: `pricedrop:${id}` });
      if (l.status !== "draft") invalidateCatalog();
      const view = await sellerListingView(db, id);
      return { ...view, readyProblems: readiness(view) };
    });
  });

  app.post("/api/listings/:id/publish", async (req, reply) => {
    noStore(reply);
    const u = requireUser(req);
    const { id } = parse(idParam, req.params);
    parse(z.object({ confirm: z.literal(true, { error: "Confirm the preview to publish." }) }), req.body);
    return tx(actorOf(req), async (db) => {
      const l = await ownedListing(db, id, u.id);
      if (l.status !== "draft" && l.status !== "paused") throw conflict(`This listing is already ${l.status}.`);
      const view = await sellerListingView(db, id);
      const problems = readiness(view);
      if (problems.length) throw new AppError(422, "not_ready", "A few things are needed before publishing.", { problems });
      const specs = l.specs as Specs;
      const sgb = storageGb(specs.storage?.value);
      const slug = productSlug(l.category, specs.brand.value, specs.model.value, sgb);
      // A phone staff haven't added yet joins the catalog hidden, waiting for their review.
      const modelId = await resolveModel(db, l.category, specs.brand.value, specs.model.value, "suggest");
      await db.query(
        `INSERT INTO products (category, brand, model, storage_gb, slug, catalog_model_id, new_price_cents) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (slug) DO NOTHING`,
        [l.category, specs.brand.value, specs.model.value, sgb, slug, modelId, libraryPriceCents(l.category, specs.brand.value, specs.model.value, sgb)],
      );
      const product = await one(db, "SELECT id FROM products WHERE slug = $1", [slug]);
      await db.query(
        `UPDATE listings SET status = CASE WHEN quantity_available > 0 THEN 'active' ELSE 'sold_out' END,
           product_id = $2, brand = $3, model = $4, title = $5, expires_at = $6,
           published_at = coalesce(published_at, now()), updated_at = now(), version = version + 1
         WHERE id = $1`,
        [id, product.id, specs.brand.value, specs.model.value, buildTitle(l.category, specs), expiryFromNow()],
      );
      await db.query("UPDATE media SET is_public = true WHERE listing_id = $1 AND kind = 'photo'", [id]);
      await audit(db, { actorId: u.id, actorType: "user", action: "listing.published", targetType: "listing", targetId: id, ip: req.ip, requestId: req.id });
      // Saved-search alerts go out the first time a listing goes live, not when it's resumed.
      if (!l.published_at) await enqueue(db, "alerts.new_listing", { listingId: id }, { dedupeKey: `newlisting:${id}` });
      invalidateCatalog();
      return { ok: true, id, productId: product.id };
    });
  });

  // Pause hides a listing; resume (also "renew" for an expired one) puts it back for another full period.
  for (const [action, from, to] of [
    ["pause", ["active", "sold_out"], "paused"],
    ["resume", ["paused", "expired"], "active"],
  ] as const) {
    app.post(`/api/listings/:id/${action}`, async (req) => {
      const u = requireUser(req);
      const { id } = parse(idParam, req.params);
      return tx(actorOf(req), async (db) => {
        const l = await ownedListing(db, id, u.id);
        if (!(from as readonly string[]).includes(l.status)) throw conflict(`This listing is ${l.status}.`);
        const next = to === "active" && l.quantity_available === 0 ? "sold_out" : to;
        await db.query("UPDATE listings SET status = $2, expires_at = CASE WHEN $3 THEN $4::timestamptz ELSE expires_at END, updated_at = now() WHERE id = $1", [
          id,
          next,
          to === "active",
          expiryFromNow(),
        ]);
        await db.query("UPDATE media SET is_public = $2 WHERE listing_id = $1 AND kind = 'photo'", [id, next !== "paused"]);
        if (next !== "paused") await syncListingStatus(db, id); // nothing left but a reservation → reserved
        await audit(db, { actorId: u.id, actorType: "user", action: `listing.${action}`, targetType: "listing", targetId: id, details: { from: l.status }, ip: req.ip, requestId: req.id });
        invalidateCatalog();
        return { ok: true, status: (await one(db, "SELECT status FROM listings WHERE id = $1", [id])).status };
      });
    });
  }

  app.delete("/api/listings/:id", async (req) => {
    const u = requireUser(req);
    const { id } = parse(idParam, req.params);
    const keys = await tx(actorOf(req), async (db) => {
      const l = await ownedListing(db, id, u.id);
      if (l.status !== "draft") throw conflict("Only drafts can be deleted. Pause the listing instead.");
      const media = await many(db, "SELECT storage_key FROM media WHERE listing_id = $1", [id]);
      await db.query("DELETE FROM ai_extractions WHERE listing_id = $1", [id]);
      await db.query("DELETE FROM listings WHERE id = $1", [id]);
      return media.map((m) => m.storage_key);
    });
    for (const k of keys) await storage.delete(k);
    return { ok: true };
  });

  // --- Photos ---
  app.post("/api/listings/:id/photos", async (req, reply) => {
    noStore(reply);
    const u = requireUser(req);
    const { id } = parse(idParam, req.params);
    const { view } = parse(z.object({ view: z.string().regex(/^[a-z_]{2,20}$/) }), req.query);
    await rateLimit(
      [
        { key: `upload:${u.id}:1h`, max: 120, windowSec: 3600 },
        { key: `upload:ip:${req.ip}:1h`, max: 300, windowSec: 3600 },
      ],
      "Too many uploads. Try again in a while.",
    );
    // Check the listing before decoding anything: image processing is the expensive part.
    await tx(actorOf(req), (db) => ownedListing(db, id, u.id));
    const buf = await readUpload(req);
    const img = await processPhoto(buf);
    const mediaId = randomUUID();
    const key = `photos/${mediaId}`;
    await storage.put(`${key}/full.webp`, img.full);
    await storage.put(`${key}/thumb.webp`, img.thumb);
    try {
      return await tx(actorOf(req), async (db) => {
        const l = await ownedListing(db, id, u.id);
        const allowed = [...PHOTO_VIEWS[l.category as Category].map((v) => v.view), "damage", "other"];
        if (!allowed.includes(view)) throw badRequest("Unknown photo step.");
        const count = await one(db, "SELECT count(*)::int AS n FROM media WHERE listing_id = $1 AND kind = 'photo'", [id]);
        if (count.n >= 20) throw badRequest("A listing can have up to 20 photos.");
        await db.query(
          `INSERT INTO media (id, owner_id, listing_id, kind, view, storage_key, is_public, width, height, bytes, sha256, blur_score, is_blurry, position)
           VALUES ($1, $2, $3, 'photo', $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
          [mediaId, u.id, id, view, key, ["active", "reserved", "sold_out"].includes(l.status), img.width, img.height, img.full.length, sha256(img.full), img.blurScore, img.isBlurry, count.n],
        );
        if (l.status !== "draft") invalidateCatalog();
        const v = await sellerListingView(db, id);
        return { photo: v.photos.find((p) => p.id === mediaId), missingViews: v.missingViews, blurry: img.isBlurry };
      });
    } catch (err) {
      await storage.delete(key);
      throw err;
    }
  });

  app.patch("/api/media/:id", async (req) => {
    const u = requireUser(req);
    const { id } = parse(idParam, req.params);
    parse(z.object({ keepAnyway: z.literal(true) }), req.body);
    await tx(actorOf(req), async (db) => {
      const r = await db.query("UPDATE media SET is_blurry = false WHERE id = $1 AND owner_id = $2", [id, u.id]);
      if (!r.rowCount) throw notFound();
    });
    return { ok: true };
  });

  app.delete("/api/media/:id", async (req) => {
    const u = requireUser(req);
    const { id } = parse(idParam, req.params);
    const key = await tx(actorOf(req), async (db) => {
      const m = await one(db, "DELETE FROM media WHERE id = $1 AND owner_id = $2 RETURNING storage_key, listing_id", [id, u.id]);
      if (!m) throw notFound();
      invalidateCatalog();
      return m.storage_key;
    });
    await storage.delete(key);
    return { ok: true };
  });

  // --- AI-assisted draft from an About-screen image ---
  app.post("/api/listings/:id/about", async (req, reply) => {
    noStore(reply);
    const u = requireUser(req);
    const { id } = parse(idParam, req.params);
    const aiSettings = await tx(actorOf(req), (db) => getSetting<{ enabled: boolean; user_daily_limit: number }>(db, "ai"));
    if (!aiSettings?.enabled || config.AI_PROVIDER === "off")
      throw new AppError(503, "ai_unavailable", "Reading screenshots is switched off right now. Enter the details yourself; it only takes a minute.");
    await rateLimit(
      [
        { key: `ai:${u.id}:1h`, max: 10, windowSec: 3600 },
        { key: `ai:${u.id}:1d`, max: aiSettings.user_daily_limit ?? config.AI_USER_DAILY_LIMIT, windowSec: 86_400 },
        { key: `ai:ip:${req.ip}:1h`, max: 30, windowSec: 3600 },
      ],
      "You've reached today's limit for reading screenshots. Enter the details yourself instead.",
    );
    await tx(actorOf(req), (db) => ownedListing(db, id, u.id));
    const buf = await readUpload(req);
    const png = await normaliseForOcr(buf);
    const mediaId = randomUUID();
    const key = `about/${mediaId}`;
    // The unredacted original is private, never served, and deleted by the worker after redaction.
    await storage.put(`${key}/original.png`, png);
    try {
      return await tx(actorOf(req), async (db) => {
        const l = await ownedListing(db, id, u.id);
        if (l.status !== "draft") throw conflict("Screenshots can only be read for drafts.");
        await db.query(
          `INSERT INTO media (id, owner_id, listing_id, kind, view, storage_key, bytes, sha256) VALUES ($1, $2, $3, 'about', 'about', $4, $5, $6)`,
          [mediaId, u.id, id, key, png.length, sha256(png)],
        );
        const ex = await one(
          db,
          "INSERT INTO ai_extractions (listing_id, seller_id, media_id, provider) VALUES ($1, $2, $3, $4) RETURNING id",
          [id, u.id, mediaId, config.AI_PROVIDER],
        );
        await enqueue(db, "ai.extract", { extractionId: ex.id }, { maxAttempts: 2 });
        return { extractionId: ex.id, status: "queued" };
      });
    } catch (err) {
      await storage.delete(key);
      throw err;
    }
  });

  app.get("/api/listings/:id/ai", async (req, reply) => {
    noStore(reply);
    const u = requireUser(req);
    const { id } = parse(idParam, req.params);
    return tx(actorOf(req), async (db) => {
      await ownedListing(db, id, u.id);
      const view = await sellerListingView(db, id);
      return { ai: view.ai, specs: view.specs, questions: view.questions, aboutImage: view.aboutImage };
    });
  });
}

export async function readUpload(req: FastifyRequest): Promise<Buffer> {
  if (!req.isMultipart()) throw badRequest("Upload the image as a file.");
  let file;
  try {
    file = await req.file({ limits: { fileSize: config.MAX_UPLOAD_MB * 1024 * 1024, files: 1 } });
  } catch {
    throw badRequest("Upload one image file.");
  }
  if (!file) throw badRequest("Choose an image to upload.");
  try {
    return await file.toBuffer();
  } catch {
    throw new AppError(413, "too_large", `Images must be under ${config.MAX_UPLOAD_MB} MB.`);
  }
}
