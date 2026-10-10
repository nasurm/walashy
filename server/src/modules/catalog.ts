import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { publicMediaUrl, storage, verifyMediaSignature } from "../adapters/storage/index.js";
import { payments } from "../adapters/payments/index.js";
import { config } from "../config.js";
import { cached } from "../lib/cache.js";
import { ANON, SYSTEM, many, one, tx, type Db } from "../lib/db.js";
import { notFound } from "../lib/errors.js";
import { actorOf, idParam, noStore, parse } from "../http.js";
import { CONDITIONS, CONDITION_LABELS, publicSpecs } from "./listing-rules.js";
import { parseQuery } from "./search-parse.js";

const searchQuery = z.object({
  q: z.string().max(200).optional().default(""),
  category: z.enum(["phone", "laptop"]).optional(),
  maxPrice: z.coerce.number().int().min(1).optional(),
  minPrice: z.coerce.number().int().min(0).optional(),
  minCondition: z.enum(CONDITIONS).optional(),
  quantity: z.coerce.number().int().min(1).max(10_000).optional(),
  delivery: z.enum(["delivery", "pickup", "any"]).optional(),
  city: z.string().max(60).optional(),
  productId: z.uuid().optional(),
  sort: z.enum(["best", "price", "newest"]).default("best"),
  limit: z.coerce.number().int().min(1).max(60).default(30),
});

/** Public catalog data only, so responses are safe to share between users and cache in a CDN. */
function publicCache(reply: FastifyReply, seconds: number) {
  reply.header("Cache-Control", `public, max-age=${seconds}, s-maxage=${seconds * 2}, stale-while-revalidate=60`);
}

export async function catalogRoutes(app: FastifyInstance) {
  // Public market settings the app needs before sign-in.
  app.get("/api/config", async (_req, reply) => {
    publicCache(reply, 300);
    return { currency: config.CURRENCY, country: config.COUNTRY, countryCode: config.DEFAULT_COUNTRY_CODE, sandboxPayments: payments.isSandbox, locales: ["ar", "en"] };
  });

  app.get("/api/catalog/search", async (req, reply) => {
    const p = parse(searchQuery, req.query);
    const parsed = parseQuery(p.q);
    const f = {
      terms: parsed.terms,
      category: p.category ?? parsed.category,
      maxPriceCents: p.maxPrice ?? parsed.maxPriceCents,
      minPriceCents: p.minPrice ?? parsed.minPriceCents,
      minCondition: p.minCondition ?? parsed.minCondition,
      quantity: p.quantity ?? parsed.quantity ?? 1,
      delivery: p.delivery ?? (parsed.delivery ? "delivery" : parsed.pickup ? "pickup" : "any"),
      city: p.city?.trim() || undefined,
      productId: p.productId,
      sort: p.sort,
      limit: p.limit,
    };
    publicCache(reply, 15);
    return cached(`search:${JSON.stringify(f)}`, 15_000, () => runSearch(f));
  });

  app.get("/api/catalog/listings/:id", async (req, reply) => {
    const { id } = parse(idParam, req.params);
    const data = await cached(`listing:${id}`, 15_000, () => listingDetail(id));
    if (!data) throw notFound("This listing isn't available.");
    publicCache(reply, 15);
    return data;
  });

  app.get("/api/catalog/products/:id", async (req, reply) => {
    const { id } = parse(idParam, req.params);
    const data = await tx(ANON, async (db) => {
      const p = await one(db, "SELECT id, category, brand, model, storage_gb FROM products WHERE id = $1", [id]);
      if (!p) return null;
      const stats = await one(
        db,
        `SELECT
           (SELECT min(price_cents) FROM listings WHERE product_id = $1 AND status = 'active') AS lowest_ask_cents,
           (SELECT count(*) FROM listings WHERE product_id = $1 AND status = 'active') AS listing_count,
           (SELECT max(unit_price_cents) FROM offers WHERE product_id = $1 AND status = 'active' AND expires_at > now()) AS best_offer_cents,
           (SELECT count(*) FROM offers WHERE product_id = $1 AND status = 'active' AND expires_at > now()) AS offer_count`,
        [id],
      );
      return {
        id: p.id,
        category: p.category,
        name: [p.brand, p.model, p.storage_gb ? `${p.storage_gb} GB` : null].filter(Boolean).join(" "),
        lowestAskCents: stats.lowest_ask_cents,
        bestOfferCents: stats.best_offer_cents,
        listingCount: stats.listing_count,
        offerCount: stats.offer_count,
      };
    });
    if (!data) throw notFound();
    publicCache(reply, 15);
    return data;
  });

  app.get("/api/sellers/:id", async (req, reply) => {
    const { id } = parse(idParam, req.params);
    const data = await tx(ANON, async (db) => {
      const s = await one(db, "SELECT id, display_name, city, seller_status, created_at FROM public_profiles WHERE id = $1", [id]);
      if (!s) return null;
      const reviews = await many(
        db,
        `SELECT r.rating, r.body, r.created_at, l.title FROM reviews r JOIN listings l ON l.id = r.listing_id
         WHERE r.seller_id = $1 AND r.hidden_at IS NULL ORDER BY r.created_at DESC LIMIT 20`,
        [id],
      );
      const agg = await sellerRating(db, id);
      return {
        id: s.id,
        displayName: s.display_name,
        city: s.city,
        verified: s.seller_status === "verified",
        memberSince: s.created_at,
        rating: agg,
        reviews: reviews.map((r) => ({ rating: r.rating, body: r.body, createdAt: r.created_at, item: r.title })),
      };
    });
    if (!data) throw notFound();
    publicCache(reply, 30);
    return data;
  });

  // --- Media ---
  app.get("/media/public/:id/:variant", async (req, reply) => {
    const { id, variant } = parse(z.object({ id: z.uuid(), variant: z.enum(["full", "thumb"]) }), req.params);
    const m = await tx(ANON, (db) => one(db, "SELECT storage_key FROM media WHERE id = $1 AND is_public AND kind = 'photo'", [id]));
    const buf = m && (await storage.get(`${m.storage_key}/${variant}.webp`));
    if (!buf) throw notFound();
    reply.header("Cache-Control", "public, max-age=86400");
    reply.header("Content-Type", "image/webp");
    reply.header("X-Content-Type-Options", "nosniff");
    return reply.send(buf);
  });

  app.get("/media/:id/:variant", async (req, reply) => {
    const { id, variant } = parse(z.object({ id: z.uuid(), variant: z.enum(["full", "thumb"]) }), req.params);
    const { exp, sig } = parse(z.object({ exp: z.string(), sig: z.string() }), req.query);
    if (!verifyMediaSignature(id, variant, exp, sig)) throw notFound();
    const m = await tx(SYSTEM, (db) => one(db, "SELECT storage_key, kind, redacted FROM media WHERE id = $1", [id]));
    if (!m) throw notFound();
    // About-screen images are only ever served in their redacted form.
    const file = m.kind === "about" ? (m.redacted ? `${m.storage_key}/redacted.png` : null) : `${m.storage_key}/${variant}.webp`;
    const buf = file && (await storage.get(file));
    if (!buf) throw notFound();
    noStore(reply);
    reply.header("Content-Type", m.kind === "about" ? "image/png" : "image/webp");
    reply.header("X-Content-Type-Options", "nosniff");
    return reply.send(buf);
  });

  // Favourite state is user-specific, so it lives outside the cacheable catalog responses.
  app.get("/api/catalog/listings/:id/me", async (req, reply) => {
    noStore(reply);
    const { id } = parse(idParam, req.params);
    if (!req.user) return { favorite: false, isOwner: false };
    return tx(actorOf(req), async (db) => {
      const fav = await one(db, "SELECT 1 FROM favorites WHERE user_id = $1 AND listing_id = $2", [req.user!.id, id]);
      const own = await one(db, "SELECT 1 FROM listings WHERE id = $1 AND seller_id = $2", [id, req.user!.id]);
      return { favorite: !!fav, isOwner: !!own };
    });
  });
}

export async function sellerRating(db: Db, sellerId: string) {
  const r = await one(
    db,
    "SELECT round(avg(rating)::numeric, 1)::float AS avg, count(*)::int AS count FROM reviews WHERE seller_id = $1 AND hidden_at IS NULL",
    [sellerId],
  );
  return { average: r.avg, count: r.count };
}

type Filters = {
  terms: string[];
  category?: "phone" | "laptop";
  maxPriceCents?: number;
  minPriceCents?: number;
  minCondition?: string;
  quantity: number;
  delivery: string;
  city?: string;
  productId?: string;
  sort: string;
  limit: number;
};

async function runSearch(f: Filters) {
  const where = ["l.status = 'active'", "l.quantity_available >= $1"];
  const params: unknown[] = [f.quantity];
  const add = (sql: string, v: unknown) => {
    params.push(v);
    where.push(sql.replace("?", `$${params.length}`));
  };
  let rank: string | null = null;
  if (f.terms.length) {
    params.push(f.terms.map((t) => `${t}:*`).join(" & "));
    const i = params.length;
    where.push(`(l.search_tsv @@ to_tsquery('simple', $${i}) OR l.title ILIKE $${i + 1})`);
    params.push(`%${f.terms.join("%")}%`);
    rank = `ts_rank(l.search_tsv, to_tsquery('simple', $${i}))`;
  }
  if (f.category) add("l.category = ?", f.category);
  if (f.maxPriceCents) add("l.price_cents <= ?", f.maxPriceCents);
  if (f.minPriceCents) add("l.price_cents >= ?", f.minPriceCents);
  if (f.minCondition) add("condition_rank(l.condition) >= condition_rank(?)", f.minCondition);
  if (f.delivery === "delivery") where.push("l.delivery_available");
  if (f.delivery === "pickup") where.push("l.pickup_available");
  if (f.city) add("l.city ILIKE ?", f.city);
  if (f.productId) add("l.product_id = ?", f.productId);
  const order =
    f.sort === "price" ? "l.price_cents ASC, l.published_at DESC" : f.sort === "best" && rank ? `${rank} DESC, l.published_at DESC` : "l.published_at DESC";
  params.push(f.limit);

  return tx(ANON, async (db) => {
    const rows = await many(
      db,
      `SELECT l.id, l.title, l.category, l.condition, l.price_cents, l.currency, l.quantity_available, l.city,
              l.pickup_available, l.delivery_available, l.delivery_fee_cents, l.delivery_days, l.product_id, l.published_at,
              p.display_name AS seller_name, p.seller_status, p.id AS seller_id,
              (SELECT m.id FROM media m WHERE m.listing_id = l.id AND m.kind = 'photo' AND m.is_public
                 ORDER BY m.position, m.created_at LIMIT 1) AS cover_id,
              (SELECT round(avg(r.rating)::numeric, 1)::float FROM reviews r WHERE r.seller_id = l.seller_id AND r.hidden_at IS NULL) AS rating,
              (SELECT count(*)::int FROM reviews r WHERE r.seller_id = l.seller_id AND r.hidden_at IS NULL) AS review_count
       FROM listings l JOIN public_profiles p ON p.id = l.seller_id
       WHERE ${where.join(" AND ")}
       ORDER BY ${order} LIMIT $${params.length}`,
      params,
    );
    return {
      filters: {
        terms: f.terms,
        category: f.category ?? null,
        maxPriceCents: f.maxPriceCents ?? null,
        minPriceCents: f.minPriceCents ?? null,
        minCondition: f.minCondition ?? null,
        quantity: f.quantity,
        delivery: f.delivery,
        city: f.city ?? null,
      },
      results: rows.map((r) => {
        const useDelivery = f.delivery === "delivery" || (!r.pickup_available && r.delivery_available);
        const subtotal = r.price_cents * f.quantity;
        const deliveryFee = useDelivery ? r.delivery_fee_cents : 0;
        return {
          id: r.id,
          title: r.title,
          category: r.category,
          condition: r.condition,
          conditionLabel: CONDITION_LABELS[r.condition],
          priceCents: r.price_cents,
          currency: r.currency,
          quantityAvailable: r.quantity_available,
          city: r.city,
          pickupAvailable: r.pickup_available,
          deliveryAvailable: r.delivery_available,
          deliveryFeeCents: r.delivery_fee_cents,
          deliveryDays: r.delivery_days,
          productId: r.product_id,
          coverUrl: r.cover_id ? publicMediaUrl(r.cover_id, "thumb") : null,
          seller: { id: r.seller_id, displayName: r.seller_name, verified: r.seller_status === "verified", rating: r.rating, reviewCount: r.review_count },
          quote: { quantity: f.quantity, subtotalCents: subtotal, deliveryFeeCents: deliveryFee, totalCents: subtotal + deliveryFee, fulfillment: useDelivery ? "delivery" : "pickup" },
        };
      }),
    };
  });
}

async function listingDetail(id: string) {
  return tx(ANON, async (db) => {
    const l = await one(
      db,
      `SELECT l.*, p.display_name AS seller_name, p.seller_status, p.city AS seller_city, p.created_at AS seller_since
       FROM listings l JOIN public_profiles p ON p.id = l.seller_id WHERE l.id = $1`,
      [id],
    );
    if (!l || !["active", "sold_out"].includes(l.status)) return null;
    const photos = await many(db, "SELECT * FROM media WHERE listing_id = $1 AND kind = 'photo' AND is_public ORDER BY position, created_at", [id]);
    const rating = await sellerRating(db, l.seller_id);
    const bestOffer = await one(
      db,
      `SELECT max(unit_price_cents) AS cents FROM offers WHERE product_id = $1 AND status = 'active' AND expires_at > now()`,
      [l.product_id],
    );
    return {
      id: l.id,
      status: l.status,
      title: l.title,
      category: l.category,
      productId: l.product_id,
      specs: publicSpecs(l.specs),
      condition: l.condition,
      conditionLabel: CONDITION_LABELS[l.condition],
      defects: l.defects,
      accessories: l.accessories,
      description: l.description,
      priceCents: l.price_cents,
      currency: l.currency,
      quantityAvailable: l.quantity_available,
      city: l.city,
      pickupAvailable: l.pickup_available,
      deliveryAvailable: l.delivery_available,
      deliveryFeeCents: l.delivery_fee_cents,
      deliveryDays: l.delivery_days,
      aiAssisted: l.listing_mode === "ai",
      publishedAt: l.published_at,
      photos: photos.map((m) => ({ id: m.id, view: m.view, url: publicMediaUrl(m.id, "full"), thumbUrl: publicMediaUrl(m.id, "thumb"), width: m.width, height: m.height })),
      seller: { id: l.seller_id, displayName: l.seller_name, verified: l.seller_status === "verified", city: l.seller_city, memberSince: l.seller_since, rating },
      bestOfferCents: bestOffer?.cents ?? null,
    };
  });
}
