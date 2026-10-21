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

// Walashy takes no fee and holds no money, so the numbers that matter are the market's: how many deals start,
// how many both sides confirm, the value people report agreeing, and the contact that leads there.
async function kpis(db: Db, from: Date, to: Date) {
  return one(
    db,
    `SELECT
       (SELECT coalesce(sum(agreed_price_cents * quantity), 0)::bigint FROM conversations WHERE completed_at >= $1 AND completed_at < $2) AS value_cents,
       (SELECT count(*)::int FROM conversations WHERE completed_at >= $1 AND completed_at < $2) AS completed,
       (SELECT count(*)::int FROM conversations WHERE created_at >= $1 AND created_at < $2) AS deals,
       (SELECT count(*)::int FROM conversations WHERE cancelled_at >= $1 AND cancelled_at < $2) AS cancelled,
       (SELECT count(DISTINCT buyer_id)::int FROM conversations WHERE created_at >= $1 AND created_at < $2) AS buyers,
       (SELECT count(*)::int FROM listing_events WHERE kind IN ('whatsapp', 'call') AND created_at >= $1 AND created_at < $2) AS reveals,
       (SELECT count(*)::int FROM listing_events WHERE kind = 'view' AND created_at >= $1 AND created_at < $2) AS views,
       (SELECT count(*)::int FROM users WHERE created_at >= $1 AND created_at < $2) AS new_users,
       (SELECT count(*)::int FROM listings WHERE published_at >= $1 AND published_at < $2) AS new_listings`,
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
           (SELECT coalesce(sum(agreed_price_cents * quantity), 0)::bigint FROM conversations c WHERE c.completed_at >= b.t AND c.completed_at < b.t + ('1 ' || $3)::interval) AS value_cents,
           (SELECT count(*)::int FROM conversations c WHERE c.completed_at >= b.t AND c.completed_at < b.t + ('1 ' || $3)::interval) AS completed,
           (SELECT count(*)::int FROM conversations c WHERE c.created_at >= b.t AND c.created_at < b.t + ('1 ' || $3)::interval) AS deals,
           (SELECT count(*)::int FROM users u WHERE u.created_at >= b.t AND u.created_at < b.t + ('1 ' || $3)::interval) AS new_users,
           (SELECT count(*)::int FROM listings l WHERE l.published_at >= b.t AND l.published_at < b.t + ('1 ' || $3)::interval) AS new_listings,
           (SELECT count(*)::int FROM listing_events e WHERE e.kind IN ('whatsapp', 'call') AND e.created_at >= b.t AND e.created_at < b.t + ('1 ' || $3)::interval) AS reveals
         FROM b ORDER BY b.t`,
        [r.from, r.to, r.interval],
      );
      const done = `FROM conversations c JOIN listings l ON l.id = c.listing_id WHERE c.completed_at >= $1 AND c.completed_at < $2`;
      const topBrands = await many(db, `SELECT l.brand, count(*)::int AS deals, sum(c.quantity)::int AS units, sum(c.agreed_price_cents * c.quantity)::bigint AS value_cents ${done} GROUP BY l.brand ORDER BY value_cents DESC LIMIT 10`, [r.from, r.to]);
      const topProducts = await many(db, `SELECT l.brand || ' ' || l.model AS product, count(*)::int AS deals, sum(c.quantity)::int AS units, sum(c.agreed_price_cents * c.quantity)::bigint AS value_cents ${done} GROUP BY 1 ORDER BY value_cents DESC LIMIT 10`, [r.from, r.to]);
      const byCity = await many(db, `SELECT l.city, count(*)::int AS deals, sum(c.agreed_price_cents * c.quantity)::bigint AS value_cents ${done} GROUP BY l.city ORDER BY value_cents DESC LIMIT 10`, [r.from, r.to]);
      const topSellers = await many(
        db,
        `SELECT u.id, u.display_name, u.seller_status, count(*)::int AS deals, sum(c.agreed_price_cents * c.quantity)::bigint AS value_cents,
           (SELECT round(avg(rating)::numeric, 1)::float FROM reviews rv WHERE rv.reviewee_id = u.id AND rv.hidden_at IS NULL) AS rating
         FROM conversations c JOIN users u ON u.id = c.seller_id WHERE c.completed_at >= $1 AND c.completed_at < $2
         GROUP BY u.id ORDER BY value_cents DESC LIMIT 10`,
        [r.from, r.to],
      );
      const dealsByStatus = await many(db, "SELECT deal_status AS status, count(*)::int AS n FROM conversations WHERE created_at >= $1 AND created_at < $2 GROUP BY deal_status ORDER BY n DESC", [r.from, r.to]);
      // How first contact happens: in-app chat, WhatsApp, or a call.
      const channels = await many(db, "SELECT source, count(*)::int AS n FROM conversations WHERE created_at >= $1 AND created_at < $2 GROUP BY source", [r.from, r.to]);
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
                (SELECT count(*) FROM jobs WHERE status = 'failed')::int AS failed_jobs,
                -- Seller says it's handed over, buyer hasn't confirmed for 3 days: worth a look.
                (SELECT count(*) FROM conversations WHERE deal_status <> 'completed' AND deal_status <> 'cancelled'
                   AND seller_confirmed_at < now() - interval '3 days' AND buyer_confirmed_at IS NULL)::int AS unconfirmed_handovers,
                (SELECT count(*) FROM listings WHERE status = 'active')::int AS active_listings,
                (SELECT count(*) FROM conversations WHERE deal_status IN ('open', 'agreed', 'reserved'))::int AS open_deals,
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
        dealsByStatus,
        channels,
        inventory,
        byCondition,
        attention,
      };
    });
  });

  // ---- Global search: people, listings and deals from one box ----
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
      // Deals are found by the start of their ID (as shown in the console, e.g. "#1a2b3c4d") or their bill-of-sale code.
      deals: !/^#?[0-9a-z-]{4,36}$/i.test(q) ? [] : await many(
        db,
        `SELECT c.id, c.deal_status, c.agreed_price_cents * c.quantity AS total_cents, l.currency, c.created_at, b.display_name AS buyer_name, l.title
         FROM conversations c JOIN users b ON b.id = c.buyer_id JOIN listings l ON l.id = c.listing_id
         WHERE c.id::text LIKE lower($1) || '%' OR c.receipt_code = upper($1) ORDER BY c.created_at DESC LIMIT 6`,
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
           contact_whatsapp, contact_calls,
           (SELECT round(avg(rating)::numeric, 1)::float FROM reviews r WHERE r.reviewee_id = u.id AND r.hidden_at IS NULL) AS rating,
           (SELECT count(*)::int FROM reviews r WHERE r.reviewee_id = u.id AND r.hidden_at IS NULL) AS review_count,
           (SELECT coalesce(sum(agreed_price_cents * quantity), 0)::bigint FROM conversations c WHERE c.seller_id = u.id AND c.deal_status = 'completed') AS sold_cents,
           (SELECT coalesce(sum(agreed_price_cents * quantity), 0)::bigint FROM conversations c WHERE c.buyer_id = u.id AND c.deal_status = 'completed') AS bought_cents
         FROM users u WHERE id = $1`,
        [id],
      );
      if (!user) throw notFound();
      return {
        user,
        listings: await many(db, "SELECT id, title, status, condition, price_cents, currency, quantity_available, created_at FROM listings WHERE seller_id = $1 ORDER BY created_at DESC LIMIT 50", [id]),
        deals: await many(
          db,
          `SELECT c.id, c.deal_status AS status, c.agreed_price_cents * c.quantity AS total_cents, l.currency, c.created_at, c.source,
             CASE WHEN c.buyer_id = $1 THEN 'buyer' ELSE 'seller' END AS role, c.quantity || ' × ' || l.title AS items
           FROM conversations c JOIN listings l ON l.id = c.listing_id WHERE c.buyer_id = $1 OR c.seller_id = $1 ORDER BY c.created_at DESC LIMIT 50`,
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
           (SELECT count(*)::int FROM conversations c JOIN listings l ON l.id = c.listing_id WHERE l.product_id = p.id AND c.deal_status = 'completed') AS completed_deals,
           (SELECT round(avg(c.agreed_price_cents))::int FROM conversations c JOIN listings l ON l.id = c.listing_id
              WHERE l.product_id = p.id AND c.deal_status = 'completed' AND l.condition = 'good' AND c.completed_at > now() - interval '180 days') AS avg_good_deal_cents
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
          await db.query("UPDATE listings SET status = 'removed', moderation_note = $2, updated_at = now() WHERE id = $1", [id, body.note]);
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
