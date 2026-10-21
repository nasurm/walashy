import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { publicMediaUrl } from "../adapters/storage/index.js";
import { config } from "../config.js";
import { audit } from "../lib/audit.js";
import { invalidateCatalog } from "../lib/cache.js";
import { lookupHash } from "../lib/crypto.js";
import { SYSTEM, many, one, tx, type Db } from "../lib/db.js";
import { badRequest, notFound } from "../lib/errors.js";
import { NOTIFY, notify } from "../lib/i18n.js";
import { normalizePhone } from "../lib/phone.js";
import { actorOf, idParam, parse, requireStaff } from "../http.js";

// Reporting and investigation tools for the admin console: analytics over a date range (with the
// previous period for comparison), global search, a full user profile, product prices and bulk moderation.

const TZ = "Asia/Riyadh";
const PAID = "status NOT IN ('cancelled', 'pending_payment')";

const rangeQuery = z.object({
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  interval: z.enum(["day", "week", "month"]).optional(),
});

/** Resolves the requested range (default: the last 30 days) and the equally long period before it. */
function resolveRange(q: z.infer<typeof rangeQuery>) {
  const to = q.to ?? new Date();
  const from = q.from ?? new Date(to.getTime() - 30 * 86_400_000);
  if (from >= to) throw badRequest("The start of the range must be before its end.");
  const span = to.getTime() - from.getTime();
  if (span > 3 * 366 * 86_400_000) throw badRequest("Choose a range of three years or less.");
  const days = span / 86_400_000;
  const interval = q.interval ?? (days <= 45 ? "day" : days <= 200 ? "week" : "month");
  return { from, to, prevFrom: new Date(from.getTime() - span), prevTo: from, interval };
}

async function kpis(db: Db, from: Date, to: Date) {
  return one(
    db,
    `SELECT
       (SELECT coalesce(sum(subtotal_cents + delivery_fee_cents), 0)::bigint FROM orders WHERE paid_at >= $1 AND paid_at < $2 AND ${PAID}) AS gmv_cents,
       (SELECT coalesce(sum(platform_fee_cents), 0)::bigint FROM orders WHERE paid_at >= $1 AND paid_at < $2 AND ${PAID} AND status <> 'refunded') AS fees_cents,
       (SELECT count(*)::int FROM orders WHERE paid_at >= $1 AND paid_at < $2 AND ${PAID}) AS orders,
       (SELECT count(DISTINCT buyer_id)::int FROM orders WHERE paid_at >= $1 AND paid_at < $2 AND ${PAID}) AS buyers,
       (SELECT coalesce(sum(amount_cents), 0)::bigint FROM refunds WHERE status = 'succeeded' AND created_at >= $1 AND created_at < $2) AS refunds_cents,
       (SELECT count(*)::int FROM users WHERE created_at >= $1 AND created_at < $2) AS new_users,
       (SELECT count(*)::int FROM listings WHERE published_at >= $1 AND published_at < $2) AS new_listings,
       (SELECT count(*)::int FROM offers WHERE created_at >= $1 AND created_at < $2 AND status NOT IN ('failed', 'pending_authorization')) AS offers,
       (SELECT count(*)::int FROM offers WHERE created_at >= $1 AND created_at < $2 AND status IN ('accepted', 'fulfilled')) AS offers_accepted`,
    [from, to],
  );
}

export async function adminInsightRoutes(app: FastifyInstance) {
  // ---- Analytics: KPIs with comparison, a time series and breakdowns, all for one range ----
  app.get("/api/admin/analytics", async (req) => {
    requireStaff(req);
    const r = resolveRange(parse(rangeQuery, req.query));
    return tx(actorOf(req), async (db) => {
      const [current, previous] = [await kpis(db, r.from, r.to), await kpis(db, r.prevFrom, r.prevTo)];
      const series = await many(
        db,
        `WITH b AS (
           SELECT generate_series(date_trunc($3, $1::timestamptz, '${TZ}'), $2::timestamptz - interval '1 second', ('1 ' || $3)::interval) AS t
         )
         SELECT b.t AS bucket,
           (SELECT coalesce(sum(subtotal_cents + delivery_fee_cents), 0)::bigint FROM orders o WHERE o.paid_at >= b.t AND o.paid_at < b.t + ('1 ' || $3)::interval AND o.${PAID}) AS gmv_cents,
           (SELECT count(*)::int FROM orders o WHERE o.paid_at >= b.t AND o.paid_at < b.t + ('1 ' || $3)::interval AND o.${PAID}) AS orders,
           (SELECT coalesce(sum(platform_fee_cents), 0)::bigint FROM orders o WHERE o.paid_at >= b.t AND o.paid_at < b.t + ('1 ' || $3)::interval AND o.${PAID} AND o.status <> 'refunded') AS fees_cents,
           (SELECT count(*)::int FROM users u WHERE u.created_at >= b.t AND u.created_at < b.t + ('1 ' || $3)::interval) AS new_users,
           (SELECT count(*)::int FROM listings l WHERE l.published_at >= b.t AND l.published_at < b.t + ('1 ' || $3)::interval) AS new_listings,
           (SELECT count(*)::int FROM offers f WHERE f.created_at >= b.t AND f.created_at < b.t + ('1 ' || $3)::interval AND f.status NOT IN ('failed', 'pending_authorization')) AS offers
         FROM b ORDER BY b.t`,
        [r.from, r.to, r.interval],
      );
      const paidItems = `FROM orders o JOIN order_items i ON i.order_id = o.id JOIN listings l ON l.id = i.listing_id
                         WHERE o.paid_at >= $1 AND o.paid_at < $2 AND o.${PAID}`;
      const topBrands = await many(db, `SELECT l.brand, count(DISTINCT o.id)::int AS orders, sum(i.quantity)::int AS units, sum(i.quantity * i.unit_price_cents)::bigint AS gmv_cents ${paidItems} GROUP BY l.brand ORDER BY gmv_cents DESC LIMIT 10`, [r.from, r.to]);
      const topProducts = await many(db, `SELECT l.brand || ' ' || l.model AS product, count(DISTINCT o.id)::int AS orders, sum(i.quantity)::int AS units, sum(i.quantity * i.unit_price_cents)::bigint AS gmv_cents ${paidItems} GROUP BY 1 ORDER BY gmv_cents DESC LIMIT 10`, [r.from, r.to]);
      const byCity = await many(db, `SELECT l.city, count(DISTINCT o.id)::int AS orders, sum(i.quantity * i.unit_price_cents)::bigint AS gmv_cents ${paidItems} GROUP BY l.city ORDER BY gmv_cents DESC LIMIT 10`, [r.from, r.to]);
      const topSellers = await many(
        db,
        `SELECT u.id, u.display_name, u.seller_status, count(*)::int AS orders, sum(o.subtotal_cents + o.delivery_fee_cents)::bigint AS gmv_cents,
           (SELECT round(avg(rating)::numeric, 1)::float FROM reviews rv WHERE rv.seller_id = u.id AND rv.hidden_at IS NULL) AS rating
         FROM orders o JOIN users u ON u.id = o.seller_id WHERE o.paid_at >= $1 AND o.paid_at < $2 AND o.${PAID}
         GROUP BY u.id ORDER BY gmv_cents DESC LIMIT 10`,
        [r.from, r.to],
      );
      const ordersByStatus = await many(db, "SELECT status, count(*)::int AS n FROM orders WHERE created_at >= $1 AND created_at < $2 GROUP BY status ORDER BY n DESC", [r.from, r.to]);
      const fulfillment = await many(db, `SELECT fulfillment, count(*)::int AS n FROM orders WHERE paid_at >= $1 AND paid_at < $2 AND ${PAID} GROUP BY fulfillment`, [r.from, r.to]);
      // Inventory is a snapshot of now, not of the range.
      const inventory = await many(
        db,
        `SELECT brand, count(*)::int AS listings, sum(quantity_available)::int AS units, min(price_cents)::int AS min_price_cents, round(avg(price_cents))::int AS avg_price_cents
         FROM listings WHERE status = 'active' GROUP BY brand ORDER BY listings DESC`,
      );
      const byCondition = await many(db, "SELECT condition, count(*)::int AS n FROM listings WHERE status = 'active' GROUP BY condition ORDER BY condition_rank(condition) DESC");
      const attention = await one(
        db,
        `SELECT (SELECT count(*) FROM reports WHERE status = 'open')::int AS open_reports,
                (SELECT count(*) FROM users WHERE seller_status = 'pending')::int AS pending_verifications,
                (SELECT count(*) FROM disputes WHERE status = 'open')::int AS open_disputes,
                (SELECT count(*) FROM payouts WHERE status IN ('pending', 'on_hold'))::int AS pending_payouts,
                (SELECT count(*) FROM jobs WHERE status = 'failed')::int AS failed_jobs,
                (SELECT count(*) FROM orders WHERE status = 'paid' AND paid_at < now() - interval '3 days')::int AS late_shipments,
                (SELECT count(*) FROM listings WHERE status = 'active')::int AS active_listings,
                (SELECT count(*) FROM offers WHERE status = 'active' AND expires_at > now())::int AS active_offers,
                (SELECT count(*) FROM users)::int AS users`,
      );
      return {
        range: { from: r.from, to: r.to, prevFrom: r.prevFrom, prevTo: r.prevTo, interval: r.interval },
        currency: config.CURRENCY,
        current,
        previous,
        series,
        topBrands,
        topProducts,
        topSellers,
        byCity,
        ordersByStatus,
        fulfillment,
        inventory,
        byCondition,
        attention,
      };
    });
  });

  // ---- Global search: people, listings and orders from one box ----
  app.get("/api/admin/search", async (req) => {
    requireStaff(req);
    const { q } = parse(z.object({ q: z.string().trim().min(2).max(80) }), req.query);
    let phoneHash: string | null = null;
    if (/^[+\d\s٠-٩-]{8,}$/.test(q)) {
      try {
        phoneHash = lookupHash(normalizePhone(q));
      } catch {
        phoneHash = null;
      }
    }
    // Same lookup formula as sign-in (auth.ts): addresses are only ever matched exactly, never listed.
    const emailHash = q.includes("@") ? lookupHash(`email:${q.toLowerCase()}`) : null;
    const uuid = /^[0-9a-f-]{36}$/i.test(q) ? q : null;
    return tx(actorOf(req), async (db) => ({
      users: await many(
        db,
        `SELECT id, display_name, city, phone_last4, seller_status, status, staff_role FROM users
         WHERE display_name ILIKE '%' || $1 || '%' OR phone_last4 = $1 OR phone_hash = $2 OR email_hash = $3 OR id::text = $4
         ORDER BY created_at DESC LIMIT 6`,
        [q, phoneHash, emailHash, uuid],
      ),
      listings: await many(
        db,
        `SELECT id, title, status, price_cents, currency FROM listings WHERE title ILIKE '%' || $1 || '%' OR id::text = $2 ORDER BY created_at DESC LIMIT 6`,
        [q, uuid],
      ),
      // Orders are found by the start of their ID (as shown in the console, e.g. "#1a2b3c4d").
      orders: !/^#?[0-9a-f-]{4,36}$/i.test(q) ? [] : await many(
        db,
        `SELECT o.id, o.status, o.subtotal_cents + o.delivery_fee_cents AS total_cents, o.currency, o.created_at, b.display_name AS buyer_name
         FROM orders o JOIN users b ON b.id = o.buyer_id WHERE o.id::text LIKE lower($1) || '%' ORDER BY o.created_at DESC LIMIT 6`,
        [q.replace(/^#/, "")],
      ),
    }));
  });

  // ---- One user, everything about them ----
  app.get("/api/admin/users/:id", async (req) => {
    requireStaff(req);
    const { id } = parse(idParam, req.params);
    return tx(actorOf(req), async (db) => {
      const user = await one(
        db,
        `SELECT id, display_name, city, phone_last4, email_hash IS NOT NULL AS has_email, phone_hash IS NOT NULL AS has_phone, staff_role,
           seller_status, status, totp_enabled, locale, created_at, updated_at,
           (SELECT row_to_json(b) FROM (SELECT business_name, cr_number, vat_number FROM seller_businesses WHERE user_id = u.id) b) AS business,
           (SELECT round(avg(rating)::numeric, 1)::float FROM reviews r WHERE r.seller_id = u.id AND r.hidden_at IS NULL) AS rating,
           (SELECT count(*)::int FROM reviews r WHERE r.seller_id = u.id AND r.hidden_at IS NULL) AS review_count,
           (SELECT coalesce(sum(subtotal_cents + delivery_fee_cents), 0)::bigint FROM orders o WHERE o.seller_id = u.id AND o.${PAID}) AS sold_cents,
           (SELECT coalesce(sum(subtotal_cents + delivery_fee_cents), 0)::bigint FROM orders o WHERE o.buyer_id = u.id AND o.${PAID}) AS bought_cents
         FROM users u WHERE id = $1`,
        [id],
      );
      if (!user) throw notFound();
      return {
        user,
        listings: await many(db, "SELECT id, title, status, condition, price_cents, currency, quantity_available, created_at FROM listings WHERE seller_id = $1 ORDER BY created_at DESC LIMIT 50", [id]),
        orders: await many(
          db,
          `SELECT o.id, o.status, o.subtotal_cents + o.delivery_fee_cents AS total_cents, o.currency, o.created_at,
             CASE WHEN o.buyer_id = $1 THEN 'buyer' ELSE 'seller' END AS role,
             (SELECT string_agg(i.quantity || ' × ' || i.title, ', ') FROM order_items i WHERE i.order_id = o.id) AS items
           FROM orders o WHERE o.buyer_id = $1 OR o.seller_id = $1 ORDER BY o.created_at DESC LIMIT 50`,
          [id],
        ),
        offers: await many(
          db,
          `SELECT o.id, o.status, o.quantity, o.unit_price_cents, o.currency, o.created_at, p.brand || ' ' || p.model AS product
           FROM offers o JOIN products p ON p.id = o.product_id WHERE o.buyer_id = $1 ORDER BY o.created_at DESC LIMIT 30`,
          [id],
        ),
        reports: await many(
          db,
          `SELECT r.id, r.reason, r.status, r.details, r.created_at, r.target_type, CASE WHEN r.reporter_id = $1 THEN 'by' ELSE 'against' END AS direction
           FROM reports r WHERE r.reporter_id = $1 OR (r.target_type = 'user' AND r.target_id = $1)
              OR (r.target_type = 'listing' AND r.target_id IN (SELECT id FROM listings WHERE seller_id = $1))
           ORDER BY r.created_at DESC LIMIT 30`,
          [id],
        ),
        audit: await many(
          db,
          `SELECT a.id, a.action, a.actor_type, a.created_at, a.details, u.display_name AS actor_name FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id
           WHERE a.target_id = $2 OR a.actor_id = $1 ORDER BY a.id DESC LIMIT 40`,
          [id, id],
        ),
      };
    });
  });

  // ---- Products: the catalogue behind listings, and the new price that drives "save X%" ----
  app.get("/api/admin/products", async (req) => {
    requireStaff(req);
    const rows = await tx(actorOf(req), (db) =>
      many(
        db,
        `SELECT p.id, p.category, p.brand, p.model, p.storage_gb, p.new_price_cents, p.new_price_by_staff, p.created_at,
           (SELECT count(*)::int FROM listings l WHERE l.product_id = p.id AND l.status = 'active') AS active_listings,
           (SELECT min(price_cents)::int FROM listings l WHERE l.product_id = p.id AND l.status = 'active' AND l.condition <> 'for_parts') AS lowest_ask_cents,
           (SELECT max(unit_price_cents)::int FROM offers o WHERE o.product_id = p.id AND o.status = 'active' AND o.expires_at > now()) AS best_offer_cents,
           (SELECT count(*)::int FROM offers o WHERE o.product_id = p.id AND o.status = 'active' AND o.expires_at > now()) AS active_offers
         FROM products p ORDER BY p.category DESC, p.brand, p.model, p.storage_gb`,
      ),
    );
    return { products: rows, currency: config.CURRENCY };
  });

  app.patch("/api/admin/products/:id", async (req) => {
    requireStaff(req, ["admin", "finance"]);
    const { id } = parse(idParam, req.params);
    const body = parse(z.object({ newPriceCents: z.number().int().min(100).max(100_000_000).nullable() }), req.body);
    await tx(actorOf(req), async (db) => {
      const before = await one(db, "SELECT new_price_cents FROM products WHERE id = $1", [id]);
      if (!before) throw notFound();
      // products accept updates only from the system role (RLS); the staff check above is the gate.
      await tx(SYSTEM, (sys) => sys.query("UPDATE products SET new_price_cents = $2, new_price_by_staff = true WHERE id = $1", [id, body.newPriceCents]));
      await audit(db, staffEntry(req, "admin.product.new_price", "product", id, { before: before.new_price_cents, after: body.newPriceCents }));
    });
    invalidateCatalog();
    return { ok: true };
  });

  // ---- Bulk moderation of listings ----
  app.post("/api/admin/listings/bulk", async (req) => {
    requireStaff(req, ["moderator", "admin"]);
    const body = parse(z.object({ ids: z.array(z.uuid()).min(1).max(100), action: z.enum(["remove", "restore"]), note: z.string().trim().min(3).max(300) }), req.body);
    let changed = 0;
    await tx(actorOf(req), async (db) => {
      for (const id of body.ids) {
        const l = await one(db, "SELECT id, status, seller_id, title FROM listings WHERE id = $1 FOR UPDATE", [id]);
        if (!l) continue;
        if (body.action === "remove" && l.status !== "removed") {
          await db.query("UPDATE listings SET status = 'removed', moderation_note = $2, auto_accept_enabled = false, updated_at = now() WHERE id = $1", [id, body.note]);
          await db.query("UPDATE media SET is_public = false WHERE listing_id = $1", [id]);
          await notify(db, l.seller_id, "listing.removed", NOTIFY.listingRemoved, { title: l.title, note: body.note }, "/sell");
        } else if (body.action === "restore" && l.status === "removed") {
          await db.query("UPDATE listings SET status = 'paused', moderation_note = $2, updated_at = now() WHERE id = $1", [id, body.note]);
        } else continue;
        changed++;
        await audit(db, staffEntry(req, `admin.listing.${body.action}`, "listing", id, { note: body.note, previousStatus: l.status, bulk: true }));
      }
    });
    invalidateCatalog();
    return { ok: true, changed };
  });
}

function staffEntry(req: FastifyRequest, action: string, targetType: string, targetId: string, details: Record<string, unknown> = {}) {
  return { actorId: req.user!.id, actorType: "staff" as const, action, targetType, targetId, details: { ...details, role: req.user!.staffRole }, ip: req.ip, requestId: req.id };
}

// Media URLs for admin tables (public photos only).
export const coverUrl = (id: string | null) => (id ? publicMediaUrl(id, "thumb") : null);
