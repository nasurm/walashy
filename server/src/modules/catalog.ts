import type { FastifyInstance, FastifyReply } from "fastify";
import { readFile } from "node:fs/promises";
import sharp from "sharp";
import { z } from "zod";
import { publicMediaUrl, storage, verifyMediaSignature } from "../adapters/storage/index.js";
import { config } from "../config.js";
import { cached } from "../lib/cache.js";
import { ANON, SYSTEM, many, one, tx, type Db } from "../lib/db.js";
import { notFound } from "../lib/errors.js";
import { actorOf, idParam, noStore, parse } from "../http.js";
import { CONDITIONS, CONDITION_LABELS, publicSpecs } from "./listing-rules.js";
import { warrantyView } from "./listings.js";
import { parseQuery } from "./search-parse.js";
import { catalogTree, openCategories, type CategoryNode } from "../lib/taxonomy.js";
import { colorInfo, deviceImages, devicesFor, findDevice, library, libraryPriceCents, matchColor } from "../lib/device-library.js";
import { guideKey, priceGuides, verdict } from "../lib/price-guide.js";
import { trustOf } from "../lib/trust.js";

const csv = (max: number) =>
  z
    .string()
    .max(400)
    .optional()
    .transform((v) => (v ? [...new Set(v.split(",").map((x) => x.trim()).filter(Boolean))].slice(0, max) : []));

const searchQuery = z.object({
  q: z.string().max(200).optional().default(""),
  category: z.string().max(30).optional(),
  brand: csv(12),
  series: csv(12),
  model: csv(24),
  storage: csv(8).transform((v) => v.map(Number).filter((n) => Number.isInteger(n) && n > 0)),
  maxPrice: z.coerce.number().int().min(1).optional(),
  minPrice: z.coerce.number().int().min(0).optional(),
  minCondition: z.enum(CONDITIONS).optional(),
  quantity: z.coerce.number().int().min(1).max(10_000).optional(),
  delivery: z.enum(["delivery", "pickup", "any"]).optional(),
  city: z.string().max(60).optional(),
  productId: z.uuid().optional(),
  sellerId: z.uuid().optional(),
  sort: z.enum(["best", "price", "newest", "savings"]).default("best"),
  color: csv(8),
  warranty: z.enum(["1"]).optional(),
  limit: z.coerce.number().int().min(1).max(192).default(48),
});

/** Search parameters (from the URL, or a saved search) → filters. Shared by the store and saved-search alerts. */
export async function filtersFrom(raw: unknown): Promise<Filters> {
  const p = parse(searchQuery, raw);
  const parsed = parseQuery(p.q);
  const open = await openCategories();
  // The tab chosen, else what the words asked for ("macbook" → laptops), else the first open category.
  const asked = p.category ?? parsed.category;
  const category = asked && open.includes(asked) ? asked : (open[0] ?? null);
  return {
    terms: parsed.terms,
    category,
    closedCategory: asked && !open.includes(asked) ? asked : null,
    brands: p.brand,
    series: p.series,
    models: p.model,
    storages: p.storage,
    maxPriceCents: p.maxPrice ?? parsed.maxPriceCents,
    minPriceCents: p.minPrice ?? parsed.minPriceCents,
    minCondition: p.minCondition ?? parsed.minCondition,
    quantity: p.quantity ?? parsed.quantity ?? 1,
    delivery: p.delivery ?? (parsed.delivery ? "delivery" : parsed.pickup ? "pickup" : "any"),
    city: p.city?.trim() || undefined,
    productId: p.productId,
    sellerId: p.sellerId,
    sort: p.sort,
    limit: p.limit,
    colors: p.color,
    warranty: p.warranty === "1",
  };
}

/** Public catalog data only, so responses are safe to share between users and cache in a CDN. */
function publicCache(reply: FastifyReply, seconds: number) {
  reply.header("Cache-Control", `public, max-age=${seconds}, s-maxage=${seconds * 2}, stale-while-revalidate=60`);
}

export async function catalogRoutes(app: FastifyInstance) {
  // Public market settings the app needs before sign-in.
  app.get("/api/config", async (_req, reply) => {
    publicCache(reply, 300);
    return {
      currency: config.CURRENCY,
      country: config.COUNTRY,
      countryCode: config.DEFAULT_COUNTRY_CODE,
      // Walashy is free: no fees for buyers or sellers, and payment happens directly between them.
      fees: false,
      listingDays: config.LISTING_DAYS,
      // Off until an SMS provider is set up; people then sign in with e-mail only.
      phoneSignIn: config.OTP_PROVIDER !== "off",
      locales: ["ar", "en"],
      supportWhatsapp: config.SUPPORT_WHATSAPP ?? null,
    };
  });

  // Categories open for buying and selling, as staff named and ordered them.
  app.get("/api/catalog/categories", async (_req, reply) => {
    publicCache(reply, 30);
    const tree = await catalogTree();
    return { categories: tree.filter((c) => c.visible).map((c) => ({ key: c.key, labelEn: c.labelEn, labelAr: c.labelAr })) };
  });

  app.get("/api/catalog/search", async (req, reply) => {
    const f = await filtersFrom(req.query);
    publicCache(reply, 15);
    return cached(`search:${JSON.stringify(f)}`, 15_000, () => runSearch(f));
  });

  app.get("/api/catalog/listings/:id", async (req, reply) => {
    const { id } = parse(idParam, req.params);
    const data = await publicListing(id);
    if (!data) throw notFound("This listing isn't available.");
    publicCache(reply, 15);
    return data;
  });

  app.get("/api/catalog/products/:id", async (req, reply) => {
    const { id } = parse(idParam, req.params);
    const { condition } = parse(z.object({ condition: z.enum(CONDITIONS).default("good") }), req.query);
    const data = await tx(SYSTEM, async (db) => {
      const p = await one(db, "SELECT id, category, brand, model, storage_gb, new_price_cents FROM products WHERE id = $1", [id]);
      if (!p) return null;
      const stats = await one(
        db,
        `SELECT min(price_cents) AS lowest_ask_cents, count(*)::int AS listing_count FROM listings WHERE product_id = $1 AND status = 'active'`,
        [id],
      );
      return {
        id: p.id,
        category: p.category,
        name: productName(p),
        newPriceCents: p.new_price_cents,
        lowestAskCents: stats.lowest_ask_cents,
        listingCount: stats.listing_count,
        priceGuide: (await priceGuides(db, [{ productId: id, condition }])).get(guideKey(id, condition)) ?? null,
      };
    });
    if (!data) throw notFound();
    publicCache(reply, 30);
    return data;
  });

  app.get("/api/sellers/:id", async (req, reply) => {
    const { id } = parse(idParam, req.params);
    const data = await tx(SYSTEM, async (db) => {
      const s = await one(db, "SELECT id, display_name, city, seller_status, created_at, whatsapp, calls FROM public_profiles WHERE id = $1", [id]);
      if (!s) return null;
      const reviews = await many(
        db,
        `SELECT r.rating, r.body, r.created_at, r.reviewer_role, l.title, p.display_name AS reviewer_name
         FROM reviews r JOIN listings l ON l.id = r.listing_id LEFT JOIN public_profiles p ON p.id = r.reviewer_id
         WHERE r.reviewee_id = $1 AND r.hidden_at IS NULL ORDER BY r.created_at DESC LIMIT 20`,
        [id],
      );
      const trust = (await trustOf(db, [id])).get(id)!;
      return {
        id: s.id,
        displayName: s.display_name,
        city: s.city,
        verified: s.seller_status === "verified",
        memberSince: s.created_at,
        contact: { whatsapp: s.whatsapp, calls: s.calls },
        rating: trust.rating,
        trust,
        reviews: reviews.map((r) => ({
          rating: r.rating,
          body: r.body,
          createdAt: r.created_at,
          item: r.title,
          // Reviews come from both sides of a deal: as a seller (from the buyer) or as a buyer (from the seller).
          as: r.reviewer_role === "buyer" ? "seller" : "buyer",
          by: r.reviewer_name ? firstName(r.reviewer_name) : null,
        })),
        // A verified shop's registration, shown on its page as Saudi e-commerce rules expect.
        business: s.seller_status === "verified" ? await sellerBusiness(db, s.id) : null,
      };
    });
    if (!data) throw notFound();
    publicCache(reply, 30);
    return data;
  });

  // The device library for the sell form: models with their storage options and the colours each comes in.
  app.get("/api/catalog/devices", async (req, reply) => {
    const { category } = parse(z.object({ category: z.enum(["phone", "laptop"]).default("phone") }), req.query);
    publicCache(reply, 300);
    return cached(`devices:${category}`, 60_000, async () => {
      // A colour gets an image only when there's a photo of that colour; the model's default photo is `image`.
      const img = (brand: string, model: string, color?: string) =>
        deviceImages(category, brand, model, color, { exact: !!color }).length
          ? `/api/catalog/device-image?${new URLSearchParams({ category, brand, model, ...(color ? { color } : {}) })}`
          : null;
      const brands = new Map<string, unknown[]>();
      for (const d of devicesFor(category)) {
        const list = brands.get(d.brand) ?? [];
        list.push({
          model: d.name,
          storage: d.storage,
          image: img(d.brand, d.name),
          colors: d.colors.map((c) => ({ ...c, image: img(d.brand, d.name, c.en) })),
          // The maker's price new in KSA for each storage size, for the seller's price hint.
          newPriceCents: Object.fromEntries(Object.entries(d.prices ?? {}).map(([gb, sar]) => [gb, Math.round(Number(sar) * 100)])),
        });
        brands.set(d.brand, list);
      }
      return { asOf: library().asOf, brands: [...brands].map(([brand, models]) => ({ brand, models })) };
    });
  });

  // What a phone sells for: its new price, and what sellers are asking for the same model and storage right now.
  app.get("/api/catalog/price-hint", async (req, reply) => {
    const q = parse(
      z.object({ category: z.enum(["phone", "laptop"]).default("phone"), brand: z.string().min(1).max(60), model: z.string().min(1).max(80), storage: z.coerce.number().int().min(1).max(16_384) }),
      req.query,
    );
    publicCache(reply, 120);
    return cached(`price-hint:${q.category}:${q.brand.toLowerCase()}:${q.model.toLowerCase()}:${q.storage}`, 60_000, () =>
      tx(ANON, async (db) => {
        const r = await one(
          db,
          `SELECT count(*)::int AS count, min(l.price_cents)::int AS min, max(l.price_cents)::int AS max,
             (percentile_cont(0.5) WITHIN GROUP (ORDER BY l.price_cents))::int AS median
           FROM listings l JOIN products p ON p.id = l.product_id
           WHERE l.status = 'active' AND l.condition <> 'for_parts' AND p.category = $1
             AND lower(p.brand) = lower($2) AND lower(p.model) = lower($3) AND p.storage_gb = $4`,
          [q.category, q.brand, q.model, q.storage],
        );
        return {
          newPriceCents: libraryPriceCents(q.category, q.brand, q.model, q.storage),
          listings: r.count ? { count: r.count, minCents: r.min, medianCents: r.median, maxCents: r.max } : null,
        };
      }),
    );
  });

  // A real product photo from device-library/images, resized. Only files the library lookup finds can be served.
  app.get("/api/catalog/device-image", async (req, reply) => {
    const q = parse(
      z.object({ category: z.enum(["phone", "laptop"]).default("phone"), brand: z.string().min(1).max(60), model: z.string().min(1).max(80), color: z.string().max(60).optional() }),
      req.query,
    );
    const file = deviceImages(q.category, q.brand, q.model, q.color)[0];
    if (!file) throw notFound();
    const buf = await cached(`device-image:${file}`, 10 * 60_000, async () => {
      const raw = await readFile(file);
      return sharp(raw).rotate().resize({ width: 900, height: 900, fit: "inside", withoutEnlargement: true }).webp({ quality: 82 }).toBuffer();
    });
    reply.header("Cache-Control", "public, max-age=3600");
    reply.header("Content-Type", "image/webp");
    reply.header("X-Content-Type-Options", "nosniff");
    return reply.send(buf);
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

  // Favourite state and the viewer's own deal are user-specific, so they live outside the cacheable responses.
  app.get("/api/catalog/listings/:id/me", async (req, reply) => {
    noStore(reply);
    const { id } = parse(idParam, req.params);
    if (!req.user) return { favorite: false, isOwner: false, deal: null };
    return tx(actorOf(req), async (db) => {
      const fav = await one(db, "SELECT 1 FROM favorites WHERE user_id = $1 AND listing_id = $2", [req.user!.id, id]);
      const own = await one(db, "SELECT 1 FROM listings WHERE id = $1 AND seller_id = $2", [id, req.user!.id]);
      const deal = await one(db, "SELECT id, deal_status FROM conversations WHERE listing_id = $1 AND buyer_id = $2 ORDER BY created_at DESC LIMIT 1", [id, req.user!.id]);
      return { favorite: !!fav, isOwner: !!own, deal: deal ? { id: deal.id, status: deal.deal_status } : null };
    });
  });
}

async function sellerBusiness(db: Db, sellerId: string) {
  const b = await one(db, "SELECT business_name, cr_number, vat_number FROM seller_businesses WHERE user_id = $1", [sellerId]);
  return b && { name: b.business_name, crNumber: b.cr_number, vatNumber: b.vat_number };
}
/** "Sara Al-Qahtani" → "Sara": reviews name the reviewer without their family name. */
const firstName = (name: string) => name.trim().split(/\s+/)[0];

export async function sellerRating(db: Db, sellerId: string) {
  const r = await one(
    db,
    "SELECT round(avg(rating)::numeric, 1)::float AS avg, count(*)::int AS count FROM reviews WHERE reviewee_id = $1 AND hidden_at IS NULL",
    [sellerId],
  );
  return { average: r.avg, count: r.count };
}

const productName = (p: { brand: string; model: string; storage_gb: number | null }) =>
  [p.brand, p.model, p.storage_gb ? `${p.storage_gb} GB` : null].filter(Boolean).join(" ");

/** Percent below the new price. Not shown for phones sold for parts: they are not comparable to a new one. */
const savingsPct = (price: number, newPrice: number | null, condition?: string) =>
  newPrice && newPrice > price && condition !== "for_parts" ? Math.round((1 - price / newPrice) * 100) : null;

export type Filters = {
  terms: string[];
  category: string | null;
  /** A category the search asked for that isn't open, so the app can say so instead of showing something else. */
  closedCategory: string | null;
  brands: string[];
  series: string[];
  models: string[];
  storages: number[];
  maxPriceCents?: number;
  minPriceCents?: number;
  minCondition?: string;
  quantity: number;
  delivery: string;
  city?: string;
  productId?: string;
  sellerId?: string;
  sort: string;
  limit: number;
  colors: string[];
  warranty: boolean;
};

/** WHERE clause for a search. Facets reuse it without their own filter, so counts show what each choice would add. */
export function searchWhere(f: Filters, skip: { storage?: boolean; color?: boolean } = {}) {
  const where = ["l.status = 'active'", "l.quantity_available >= $1", "l.category = $2"];
  const params: unknown[] = [f.quantity, f.category];
  if (f.closedCategory || !f.category) where.push("false");
  const add = (sql: string, v: unknown) => {
    params.push(v);
    where.push(sql.replaceAll("?", `$${params.length}`));
  };
  let rank: string | null = null;
  if (f.terms.length) {
    params.push(f.terms.map((t) => `${t}:*`).join(" & "));
    const i = params.length;
    params.push(`%${f.terms.join("%")}%`);
    where.push(`(l.search_tsv @@ to_tsquery('simple', $${i}) OR l.title ILIKE $${i + 1})`);
    rank = `ts_rank(l.search_tsv, to_tsquery('simple', $${i}))`;
  }
  // Brand, series and model follow the staff catalog, so regrouping a model there moves its listings with it.
  const inCatalog = (column: string, values: string[]) =>
    add(
      `pr.catalog_model_id IN (SELECT cm.id FROM catalog_models cm JOIN catalog_series cs ON cs.id = cm.series_id
         JOIN catalog_brands cb ON cb.id = cs.brand_id WHERE lower(${column}) = ANY(?))`,
      values.map((v) => v.toLowerCase()),
    );
  if (f.brands.length) inCatalog("cb.name", f.brands);
  if (f.series.length) inCatalog("cs.name", f.series);
  if (f.models.length) inCatalog("cm.name", f.models);
  if (f.storages.length && !skip.storage) add("pr.storage_gb = ANY(?)", f.storages);
  if (f.maxPriceCents) add("l.price_cents <= ?", f.maxPriceCents);
  if (f.minPriceCents) add("l.price_cents >= ?", f.minPriceCents);
  if (f.minCondition) add("condition_rank(l.condition) >= condition_rank(?)", f.minCondition);
  if (f.delivery === "delivery") where.push("l.delivery_available");
  if (f.delivery === "pickup") where.push("l.pickup_available");
  if (f.city) add("l.city ILIKE ?", f.city);
  if (f.productId) add("l.product_id = ?", f.productId);
  if (f.sellerId) add("l.seller_id = ?", f.sellerId);
  if (f.colors.length && !skip.color) add("lower(l.specs->'color'->>'value') = ANY(?)", f.colors.map((c) => c.toLowerCase()));
  if (f.warranty) where.push("(l.warranty = 'seller' OR (l.warranty = 'manufacturer' AND l.warranty_until >= current_date))");
  return { where: where.join(" AND "), params, rank };
}

/** The tabs the store shows, exactly as staff arranged them: visible entries only, in their order. */
function browseTabs(tree: CategoryNode[], category: string | null) {
  const labels = (n: { labelEn: string; labelAr: string }) => ({ labelEn: n.labelEn, labelAr: n.labelAr });
  const open = tree.filter((c) => c.visible);
  const brands = open.find((c) => c.key === category)?.brands.filter((b) => b.visible) ?? [];
  return {
    categories: open.map((c) => ({ key: c.key, ...labels(c) })),
    brands: brands.map((b) => ({ brand: b.name, ...labels(b) })),
    models: brands.map((b) => ({
      brand: b.name,
      series: b.series
        .filter((s) => s.visible)
        .map((s) => ({ series: s.name, ...labels(s), models: s.models.filter((m) => m.visible).map((m) => ({ model: m.name, ...labels(m) })) })),
    })),
  };
}

/** A bumped listing counts as fresh as a new one. */
const FRESH = "coalesce(l.bumped_at, l.published_at)";
/** A price cut shows as "was X" for two weeks. */
const RECENT_DROP = "l.previous_price_cents > l.price_cents AND l.price_changed_at > now() - interval '14 days'";

async function runSearch(f: Filters) {
  const { where, params, rank } = searchWhere(f);
  const order =
    f.sort === "price"
      ? `l.price_cents ASC, ${FRESH} DESC`
      : f.sort === "savings"
        ? `(CASE WHEN l.condition = 'for_parts' THEN NULL ELSE 1 - l.price_cents::float / nullif(pr.new_price_cents, 0) END) DESC NULLS LAST, ${FRESH} DESC`
        : f.sort === "best" && rank
          ? `${rank} DESC, ${FRESH} DESC`
          : `${FRESH} DESC`;
  params.push(f.limit);

  return tx(ANON, async (db) => {
    const rows = await many(
      db,
      `SELECT l.id, l.title, l.category, l.brand, l.model, l.condition, l.price_cents, l.currency, l.quantity_available, l.city,
              l.pickup_available, l.delivery_available, l.delivery_fee_cents, l.delivery_days, l.product_id, l.published_at,
              l.warranty, l.warranty_until, l.warranty_months,
              l.bumped_at, l.negotiable, CASE WHEN ${RECENT_DROP} THEN l.previous_price_cents END AS was_cents,
              pr.storage_gb, pr.new_price_cents,
              p.display_name AS seller_name, p.seller_status, p.id AS seller_id, p.phone_verified, p.whatsapp,
              (SELECT m.id FROM media m WHERE m.listing_id = l.id AND m.kind = 'photo' AND m.is_public
                 ORDER BY m.position, m.created_at LIMIT 1) AS cover_id,
              (SELECT round(avg(r.rating)::numeric, 1)::float FROM reviews r WHERE r.reviewee_id = l.seller_id AND r.hidden_at IS NULL) AS rating,
              (SELECT count(*)::int FROM reviews r WHERE r.reviewee_id = l.seller_id AND r.hidden_at IS NULL) AS review_count
       FROM listings l JOIN public_profiles p ON p.id = l.seller_id JOIN products pr ON pr.id = l.product_id
       WHERE ${where}
       ORDER BY ${order} LIMIT $${params.length}`,
      params,
    );

    // Total matches, so the page can say "48 of 112" instead of stopping silently at the limit.
    const total = (await one(db, `SELECT count(*)::int AS n FROM listings l JOIN products pr ON pr.id = l.product_id WHERE ${where}`, params.slice(0, -1)))?.n ?? rows.length;
    const st = searchWhere(f, { storage: true });
    const storages = await many(
      db,
      `SELECT pr.storage_gb AS gb, count(*)::int AS n FROM listings l JOIN products pr ON pr.id = l.product_id
       WHERE ${st.where} AND pr.storage_gb IS NOT NULL GROUP BY pr.storage_gb ORDER BY pr.storage_gb`,
      st.params,
    );

    // Colours on sale for this search (ignoring the colour filter itself), with the maker's swatch and Arabic name.
    const sc = searchWhere(f, { color: true });
    const colorRows = await many(
      db,
      `SELECT min(l.specs->'color'->>'value') AS name, count(*)::int AS n FROM listings l JOIN products pr ON pr.id = l.product_id
       WHERE ${sc.where} AND l.specs->'color'->>'value' IS NOT NULL GROUP BY lower(l.specs->'color'->>'value') ORDER BY count(*) DESC LIMIT 24`,
      sc.params,
    );
    const colors = colorRows.map((r) => ({ name: r.name as string, count: r.n as number, ...colorInfo(r.name) }));
    // Fair-price verdicts for every card, from one pass over the market.
    const guides = await priceGuides(db, rows.map((r) => ({ productId: r.product_id, condition: r.condition, excludeListingId: r.id })));

    return {
      filters: {
        colors: f.colors,
        warranty: f.warranty,
        terms: f.terms,
        category: f.category,
        brands: f.brands,
        series: f.series,
        models: f.models,
        storages: f.storages,
        maxPriceCents: f.maxPriceCents ?? null,
        minPriceCents: f.minPriceCents ?? null,
        minCondition: f.minCondition ?? null,
        quantity: f.quantity,
        delivery: f.delivery,
        city: f.city ?? null,
      },
      total,
      notice: f.closedCategory === "laptop" ? "laptops_soon" : null,
      facets: { ...browseTabs(await catalogTree(), f.category), storages: storages.map((r) => ({ gb: r.gb, count: r.n })), colors },
      results: rows.map((r) => {
        const useDelivery = f.delivery === "delivery" || (!r.pickup_available && r.delivery_available);
        const subtotal = r.price_cents * f.quantity;
        const deliveryFee = useDelivery ? r.delivery_fee_cents : 0;
        return {
          id: r.id,
          title: r.title,
          category: r.category,
          brand: r.brand,
          model: r.model,
          storageGb: r.storage_gb,
          condition: r.condition,
          conditionLabel: CONDITION_LABELS[r.condition],
          priceCents: r.price_cents,
          newPriceCents: r.new_price_cents,
          savingsPct: savingsPct(r.price_cents, r.new_price_cents, r.condition),
          currency: r.currency,
          quantityAvailable: r.quantity_available,
          city: r.city,
          pickupAvailable: r.pickup_available,
          deliveryAvailable: r.delivery_available,
          deliveryFeeCents: r.delivery_fee_cents,
          deliveryDays: r.delivery_days,
          productId: r.product_id,
          publishedAt: r.published_at,
          warranty: warrantyView(r),
          bumpedAt: r.bumped_at,
          negotiable: r.negotiable,
          wasCents: r.was_cents,
          priceVerdict: verdict(r.price_cents, guides.get(guideKey(r.product_id, r.condition, r.id)) ?? null),
          coverUrl: r.cover_id ? publicMediaUrl(r.cover_id, "thumb") : null,
          seller: {
            id: r.seller_id,
            displayName: r.seller_name,
            verified: r.seller_status === "verified",
            phoneVerified: r.phone_verified,
            whatsapp: r.whatsapp,
            rating: r.rating,
            reviewCount: r.review_count,
          },
          quote: { quantity: f.quantity, subtotalCents: subtotal, deliveryFeeCents: deliveryFee, totalCents: subtotal + deliveryFee, fulfillment: useDelivery ? "delivery" : "pickup" },
        };
      }),
    };
  });
}

/** Colours the device library knows get their Arabic name and swatch, so buyers see "تيتانيوم صحراوي" in Arabic. */
function withColorNames(category: string, brand: string, model: string, specs: ReturnType<typeof publicSpecs>) {
  const device = findDevice(category, brand, model);
  return specs.map((s) => {
    const c = s.key === "color" && device ? matchColor(device, s.value) : null;
    return c ? { ...s, value: c.en, valueAr: c.ar, hex: c.hex } : s;
  });
}

/**
 * A listing as everyone sees it, with the seller's track record; cached briefly. The API and the page's link preview
 * (seo.ts) share it, so both always see the same shape.
 */
export function publicListing(id: string) {
  return cached(`listing:${id}`, 15_000, async () => {
    const d = await listingDetail(id);
    if (!d) return null;
    // Track records read across users (system role), so they're fetched after the listing's transaction, not inside it.
    const trust = (await tx(SYSTEM, (sys) => trustOf(sys, [d.seller.id]))).get(d.seller.id)!;
    return { ...d, seller: { ...d.seller, rating: trust.rating, trust } };
  });
}

export async function listingDetail(id: string) {
  return tx(ANON, async (db) => {
    const l = await one(
      db,
      `SELECT l.*, p.display_name AS seller_name, p.seller_status, p.city AS seller_city, p.created_at AS seller_since,
              p.whatsapp, p.calls, CASE WHEN ${RECENT_DROP} THEN l.previous_price_cents END AS was_cents
       FROM listings l JOIN public_profiles p ON p.id = l.seller_id WHERE l.id = $1`,
      [id],
    );
    if (!l || !["active", "reserved", "sold_out"].includes(l.status)) return null;
    const photos = await many(db, "SELECT * FROM media WHERE listing_id = $1 AND kind = 'photo' AND is_public ORDER BY position, created_at", [id]);
    const product = await one(db, "SELECT brand, model, storage_gb, new_price_cents FROM products WHERE id = $1", [l.product_id]);
    // Same phone from other sellers: the fastest way to see whether this price is fair.
    const others = await many(
      db,
      `SELECT o.id, o.price_cents, o.currency, o.condition, o.city, o.delivery_available, p.display_name, p.seller_status,
              (SELECT m.id FROM media m WHERE m.listing_id = o.id AND m.kind = 'photo' AND m.is_public ORDER BY m.position LIMIT 1) AS cover_id
       FROM listings o JOIN public_profiles p ON p.id = o.seller_id
       WHERE o.product_id = $1 AND o.id <> $2 AND o.status = 'active' ORDER BY o.price_cents LIMIT 6`,
      [l.product_id, id],
    );
    const guide = (await priceGuides(db, [{ productId: l.product_id, condition: l.condition, excludeListingId: id }])).get(guideKey(l.product_id, l.condition, id)) ?? null;
    return {
      id: l.id,
      status: l.status,
      title: l.title,
      category: l.category,
      productId: l.product_id,
      specs: withColorNames(l.category, l.brand, l.model, publicSpecs(l.specs)),
      condition: l.condition,
      conditionLabel: CONDITION_LABELS[l.condition],
      defects: l.defects,
      accessories: l.accessories,
      description: l.description,
      priceCents: l.price_cents,
      wasCents: l.was_cents,
      negotiable: l.negotiable,
      currency: l.currency,
      quantityAvailable: l.quantity_available,
      city: l.city,
      pickupAvailable: l.pickup_available,
      deliveryAvailable: l.delivery_available,
      deliveryFeeCents: l.delivery_fee_cents,
      deliveryDays: l.delivery_days,
      aiAssisted: l.listing_mode === "ai",
      imeiRecorded: !!l.imei_hash,
      warranty: warrantyView(l),
      publishedAt: l.published_at,
      bumpedAt: l.bumped_at,
      viewCount: l.view_count,
      photos: photos.map((m) => ({ id: m.id, view: m.view, url: publicMediaUrl(m.id, "full"), thumbUrl: publicMediaUrl(m.id, "thumb"), width: m.width, height: m.height })),
      seller: {
        id: l.seller_id,
        displayName: l.seller_name,
        verified: l.seller_status === "verified",
        city: l.seller_city,
        memberSince: l.seller_since,
        business: l.seller_status === "verified" ? await sellerBusiness(db, l.seller_id) : null,
      },
      // How a buyer can reach the seller. Chat always works; the numbers themselves are revealed one at a time.
      contact: { chat: true, whatsapp: l.whatsapp, calls: l.calls },
      priceGuide: guide,
      priceVerdict: verdict(l.price_cents, guide),
      brand: product?.brand ?? l.brand,
      storageGb: product?.storage_gb ?? null,
      newPriceCents: product?.new_price_cents ?? null,
      savingsPct: savingsPct(l.price_cents, product?.new_price_cents ?? null, l.condition),
      otherSellers: others.map((o) => ({
        id: o.id,
        priceCents: o.price_cents,
        currency: o.currency,
        condition: o.condition,
        city: o.city,
        deliveryAvailable: o.delivery_available,
        seller: { displayName: o.display_name, verified: o.seller_status === "verified" },
        coverUrl: o.cover_id ? publicMediaUrl(o.cover_id, "thumb") : null,
      })),
    };
  });
}
