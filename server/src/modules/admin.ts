import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { config } from "../config.js";
import { audit } from "../lib/audit.js";
import { invalidateCatalog } from "../lib/cache.js";
import { lookupHash } from "../lib/crypto.js";
import { SYSTEM, many, one, pool, tx } from "../lib/db.js";
import { badRequest, conflict, notFound } from "../lib/errors.js";
import { NOTIFY, notify } from "../lib/i18n.js";
import { normalizePhone } from "../lib/phone.js";
import { actorOf, idParam, noStore, parse, requireStaff, type StaffRole } from "../http.js";
import { coverUrl } from "./admin-insights.js";
const MODERATION: StaffRole[] = ["moderator", "admin"];

function staffAudit(req: FastifyRequest, action: string, targetType: string, targetId: string, details: Record<string, unknown> = {}) {
  return { actorId: req.user!.id, actorType: "staff" as const, action, targetType, targetId, details: { ...details, role: req.user!.staffRole }, ip: req.ip, requestId: req.id };
}

export async function adminRoutes(app: FastifyInstance) {
  app.addHook("onRequest", async (req, reply) => {
    if (req.url.startsWith("/api/admin")) noStore(reply);
  });

  app.get("/api/admin/overview", async (req) => {
    requireStaff(req);
    return tx(actorOf(req), async (db) => {
      const c = await one(
        db,
        `SELECT
          (SELECT count(*) FROM users)::int AS users,
          (SELECT count(*) FROM users WHERE seller_status = 'pending')::int AS pending_verifications,
          (SELECT count(*) FROM listings WHERE status = 'active')::int AS active_listings,
          (SELECT count(*) FROM reports WHERE status = 'open')::int AS open_reports,
          (SELECT count(*) FROM conversations WHERE deal_status IN ('open', 'agreed', 'reserved'))::int AS open_deals,
          (SELECT count(*) FROM conversations WHERE created_at > now() - interval '1 day')::int AS deals_today,
          (SELECT count(*) FROM conversations WHERE completed_at > now() - interval '7 days')::int AS completed_7d,
          (SELECT coalesce(sum(agreed_price_cents * quantity), 0)::bigint FROM conversations WHERE completed_at > now() - interval '7 days')::bigint AS value_7d_cents,
          (SELECT count(*) FROM support_tickets WHERE status = 'open')::int AS open_support,
          ((SELECT count(*) FROM catalog_brands WHERE needs_review) + (SELECT count(*) FROM catalog_series WHERE needs_review)
            + (SELECT count(*) FROM catalog_models WHERE needs_review))::int AS catalog_review`,
      );
      return { counts: c, currency: config.CURRENCY, health: await health() };
    });
  });

  app.get("/api/admin/health", async (req) => {
    requireStaff(req);
    return health();
  });

  // ---- Users & roles ----
  app.get("/api/admin/users", async (req) => {
    requireStaff(req);
    const { q, sellerStatus } = parse(z.object({ q: z.string().max(40).optional(), sellerStatus: z.string().optional() }), req.query);
    return tx(actorOf(req), async (db) => {
      let phoneHash: string | null = null;
      if (q && /^[+\d\s٠-٩-]{8,}$/.test(q)) {
        try {
          phoneHash = lookupHash(normalizePhone(q));
        } catch {
          phoneHash = null;
        }
      }
      const rows = await many(
        db,
        `SELECT count(*) OVER()::int AS total_rows, id, display_name, phone_last4, email_hash IS NOT NULL AS has_email, city, staff_role, seller_status, status, totp_enabled, locale, created_at,
           (SELECT count(*) FROM listings l WHERE l.seller_id = u.id AND l.status = 'active')::int AS active_listings,
           (SELECT count(*) FROM conversations c WHERE c.seller_id = u.id AND c.deal_status = 'completed')::int AS sales,
           (SELECT count(*) FROM conversations c WHERE c.buyer_id = u.id AND c.deal_status = 'completed')::int AS purchases,
           (SELECT round(avg(rating)::numeric, 1)::float FROM reviews rv WHERE rv.reviewee_id = u.id AND rv.hidden_at IS NULL) AS rating,
           (SELECT count(*) FROM reports r WHERE r.target_type = 'user' AND r.target_id = u.id)::int AS reports,
           (SELECT b.business_name FROM seller_businesses b WHERE b.user_id = u.id) AS business_name,
           (SELECT b.cr_number FROM seller_businesses b WHERE b.user_id = u.id) AS cr_number,
           (SELECT b.vat_number FROM seller_businesses b WHERE b.user_id = u.id) AS vat_number
         FROM users u
         WHERE ($1::text IS NULL OR display_name ILIKE '%' || $1 || '%' OR phone_last4 = $1 OR phone_hash = $2)
           AND ($3::text IS NULL OR seller_status = $3)
         ORDER BY created_at DESC LIMIT 1000`,
        [q ?? null, phoneHash, sellerStatus ?? null],
      );
      return { users: rows, total: rows[0]?.total_rows ?? 0 };
    });
  });

  app.patch("/api/admin/users/:id", async (req) => {
    const staff = requireStaff(req, MODERATION);
    const { id } = parse(idParam, req.params);
    const body = parse(
      z.object({
        status: z.enum(["active", "suspended"]).optional(),
        sellerStatus: z.enum(["unverified", "pending", "verified", "rejected"]).optional(),
        staffRole: z.enum(["moderator", "support", "finance", "admin"]).nullable().optional(),
        reason: z.string().trim().min(3).max(300),
      }),
      req.body,
    );
    if (body.staffRole !== undefined && staff.staffRole !== "admin") throw badRequest("Only admins can change staff roles.");
    if (id === staff.id && (body.staffRole !== undefined || body.status)) throw badRequest("You can't change your own role or status.");
    await tx(actorOf(req), async (db) => {
      const before = await one(db, "SELECT status, seller_status, staff_role FROM users WHERE id = $1 FOR UPDATE", [id]);
      if (!before) throw notFound();
      await db.query(
        `UPDATE users SET status = coalesce($2, status), seller_status = coalesce($3, seller_status),
           staff_role = CASE WHEN $5 THEN $4 ELSE staff_role END, updated_at = now() WHERE id = $1`,
        [id, body.status ?? null, body.sellerStatus ?? null, body.staffRole ?? null, body.staffRole !== undefined],
      );
      await audit(db, staffAudit(req, "admin.user.updated", "user", id, { before, changes: body }));
    });
    if (body.status === "suspended" || body.staffRole !== undefined)
      await tx(SYSTEM, (db) => db.query("UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL", [id]));
    return { ok: true };
  });

  // ---- Listings & moderation ----
  app.get("/api/admin/listings", async (req) => {
    requireStaff(req);
    const { status, q } = parse(z.object({ status: z.string().optional(), q: z.string().max(80).optional() }), req.query);
    const rows = await tx(actorOf(req), (db) =>
      many(
        db,
        `SELECT count(*) OVER()::int AS total_rows, l.id, l.title, l.status, l.category, l.brand, l.model, l.condition, l.city, l.price_cents, l.currency, l.quantity_available, l.quantity_total,
           l.listing_mode, l.delivery_available, l.moderation_note, l.created_at, l.published_at, u.display_name AS seller_name, u.id AS seller_id, u.seller_status,
           (SELECT m.id FROM media m WHERE m.listing_id = l.id AND m.kind = 'photo' ORDER BY m.position LIMIT 1) AS cover_id,
           (SELECT count(*) FROM reports r WHERE r.target_type = 'listing' AND r.target_id = l.id AND r.status = 'open')::int AS open_reports,
           (SELECT count(*) FROM favorites f WHERE f.listing_id = l.id)::int AS saves,
           l.view_count AS views,
           (SELECT count(*) FROM conversations c WHERE c.listing_id = l.id)::int AS deals,
           (SELECT coalesce(sum(c.quantity), 0) FROM conversations c WHERE c.listing_id = l.id AND c.deal_status = 'completed')::int AS sold
         FROM listings l JOIN users u ON u.id = l.seller_id
         WHERE ($1::text IS NULL OR l.status = $1) AND ($2::text IS NULL OR l.title ILIKE '%' || $2 || '%')
         ORDER BY l.created_at DESC LIMIT 1000`,
        [status ?? null, q ?? null],
      ),
    );
    return { listings: rows.map(({ cover_id, ...r }) => ({ ...r, cover_url: coverUrl(cover_id) })), total: rows[0]?.total_rows ?? 0 };
  });

  app.post("/api/admin/listings/:id/moderate", async (req) => {
    requireStaff(req, MODERATION);
    const { id } = parse(idParam, req.params);
    const body = parse(z.object({ action: z.enum(["remove", "restore"]), note: z.string().trim().min(3).max(300) }), req.body);
    await tx(actorOf(req), async (db) => {
      const l = await one(db, "SELECT id, status, seller_id, title FROM listings WHERE id = $1 FOR UPDATE", [id]);
      if (!l) throw notFound();
      if (body.action === "remove") {
        if (l.status === "removed") throw conflict("Already removed.");
        await db.query("UPDATE listings SET status = 'removed', moderation_note = $2, updated_at = now() WHERE id = $1", [id, body.note]);
        await db.query("UPDATE media SET is_public = false WHERE listing_id = $1", [id]);
        await notify(db, l.seller_id, "listing.removed", NOTIFY.listingRemoved, { title: l.title, note: body.note }, `/sell`);
      } else {
        if (l.status !== "removed") throw conflict("Only removed listings can be restored.");
        await db.query("UPDATE listings SET status = 'paused', moderation_note = $2, updated_at = now() WHERE id = $1", [id, body.note]);
      }
      await audit(db, staffAudit(req, `admin.listing.${body.action}`, "listing", id, { note: body.note, previousStatus: l.status }));
    });
    invalidateCatalog();
    return { ok: true };
  });

  // ---- Reports ----
  app.get("/api/admin/reports", async (req) => {
    requireStaff(req);
    const { status } = parse(z.object({ status: z.enum(["open", "actioned", "dismissed"]).default("open") }), req.query);
    const rows = await tx(actorOf(req), (db) =>
      many(
        db,
        `SELECT r.*, u.display_name AS reporter_name,
           CASE r.target_type
             WHEN 'listing' THEN (SELECT title FROM listings WHERE id = r.target_id)
             WHEN 'user' THEN (SELECT display_name FROM users WHERE id = r.target_id)
             WHEN 'message' THEN (SELECT left(body, 200) FROM messages WHERE id = r.target_id)
           END AS target_label
         FROM reports r JOIN users u ON u.id = r.reporter_id WHERE r.status = $1 ORDER BY r.created_at LIMIT 200`,
        [status],
      ),
    );
    return { reports: rows };
  });

  app.post("/api/admin/reports/:id/resolve", async (req) => {
    requireStaff(req, ["moderator", "support", "admin"]);
    const { id } = parse(idParam, req.params);
    const body = parse(z.object({ status: z.enum(["actioned", "dismissed"]), resolution: z.string().trim().min(3).max(500) }), req.body);
    await tx(actorOf(req), async (db) => {
      const r = await one(
        db,
        "UPDATE reports SET status = $2, resolution = $3, resolved_by = $4, resolved_at = now() WHERE id = $1 AND status = 'open' RETURNING id",
        [id, body.status, body.resolution, req.user!.id],
      );
      if (!r) throw conflict("This report is already resolved.");
      await audit(db, staffAudit(req, "admin.report.resolved", "report", id, body));
    });
    return { ok: true };
  });

  app.post("/api/admin/messages/:id/hide", async (req) => {
    requireStaff(req, MODERATION);
    const { id } = parse(idParam, req.params);
    await tx(actorOf(req), async (db) => {
      const r = await db.query("UPDATE messages SET hidden_at = now() WHERE id = $1 AND hidden_at IS NULL", [id]);
      if (!r.rowCount) throw notFound();
      await audit(db, staffAudit(req, "admin.message.hidden", "message", id));
    });
    return { ok: true };
  });

  // ---- Deals: every buyer–seller conversation and where it stands (Walashy holds no money) ----
  app.get("/api/admin/deals", async (req) => {
    requireStaff(req);
    const { status } = parse(z.object({ status: z.enum(["open", "agreed", "reserved", "completed", "cancelled"]).optional() }), req.query);
    const rows = await tx(actorOf(req), (db) =>
      many(
        db,
        `SELECT count(*) OVER()::int AS total_rows, c.id, c.deal_status, c.source, c.quantity, c.agreed_price_cents, l.currency, c.created_at, c.last_message_at,
           c.reserved_at, c.seller_confirmed_at, c.buyer_confirmed_at, c.completed_at, c.cancelled_at, c.cancel_reason, c.receipt_code,
           l.id AS listing_id, l.title, l.price_cents, b.id AS buyer_id, b.display_name AS buyer_name, s.id AS seller_id, s.display_name AS seller_name,
           (SELECT count(*) FROM messages m WHERE m.conversation_id = c.id)::int AS messages,
           (SELECT count(*) FROM reports r WHERE r.target_type = 'message' AND r.target_id IN (SELECT id FROM messages m WHERE m.conversation_id = c.id))::int AS reports
         FROM conversations c JOIN listings l ON l.id = c.listing_id JOIN users b ON b.id = c.buyer_id JOIN users s ON s.id = c.seller_id
         WHERE ($1::text IS NULL OR c.deal_status = $1) ORDER BY c.last_message_at DESC LIMIT 1000`,
        [status ?? null],
      ),
    );
    return { deals: rows, total: rows[0]?.total_rows ?? 0 };
  });

  // Reading a conversation is for investigating a report; every look is audited.
  app.get("/api/admin/deals/:id", async (req) => {
    requireStaff(req, ["moderator", "support", "admin"]);
    const { id } = parse(idParam, req.params);
    return tx(actorOf(req), async (db) => {
      const deal = await one(
        db,
        `SELECT c.*, l.title, l.currency, b.display_name AS buyer_name, s.display_name AS seller_name
         FROM conversations c JOIN listings l ON l.id = c.listing_id JOIN users b ON b.id = c.buyer_id JOIN users s ON s.id = c.seller_id WHERE c.id = $1`,
        [id],
      );
      if (!deal) throw notFound();
      const messages = await many(
        db,
        `SELECT m.id, m.sender_id, m.kind, m.body, m.meta - 'phone' AS meta, m.masked, m.hidden_at, m.created_at, u.display_name AS sender_name
         FROM messages m JOIN users u ON u.id = m.sender_id WHERE m.conversation_id = $1 ORDER BY m.created_at LIMIT 500`,
        [id],
      );
      await audit(db, staffAudit(req, "admin.deal.viewed", "conversation", id));
      return { deal, messages };
    });
  });

  // ---- Settings (AI) ----
  app.get("/api/admin/settings", async (req) => {
    requireStaff(req);
    const rows = await tx(actorOf(req), (db) => many(db, "SELECT key, value, updated_at FROM settings ORDER BY key"));
    const aiToday = await tx(actorOf(req), (db) =>
      one(db, "SELECT coalesce(sum(cost_microusd), 0)::bigint AS cost, count(*)::int AS calls FROM ai_usage WHERE created_at > date_trunc('day', now())"),
    );
    return {
      settings: Object.fromEntries(rows.map((r) => [r.key, r.value])),
      ai: { provider: config.AI_PROVIDER, model: config.AI_PROVIDER === "claude" ? config.AI_MODEL : null, todayCostMicroUsd: aiToday.cost, todayCalls: aiToday.calls },
      currency: config.CURRENCY,
    };
  });

  app.put("/api/admin/settings/:key", async (req) => {
    requireStaff(req, ["admin"]);
    const { key } = parse(z.object({ key: z.enum(["ai"]) }), req.params);
    const value = parse(z.object({ enabled: z.boolean(), daily_budget_cents: z.number().int().min(0).max(1_000_000), user_daily_limit: z.number().int().min(0).max(1000) }), req.body);
    await tx(actorOf(req), async (db) => {
      const before = await one(db, "SELECT value FROM settings WHERE key = $1", [key]);
      await db.query("UPDATE settings SET value = $2, updated_at = now(), updated_by = $3 WHERE key = $1", [key, value, req.user!.id]);
      await audit(db, staffAudit(req, "admin.settings.updated", "settings", key, { before: before?.value, after: value }));
    });
    return { ok: true };
  });

  // ---- Audit log and jobs ----
  app.get("/api/admin/audit", async (req) => {
    requireStaff(req, ["admin"]);
    const f = parse(
      z.object({ q: z.string().trim().max(80).optional(), actorType: z.enum(["user", "staff", "system", "auto_rule"]).optional(), from: z.coerce.date().optional(), to: z.coerce.date().optional() }),
      req.query,
    );
    const rows = await tx(actorOf(req), (db) =>
      many(
        db,
        `SELECT count(*) OVER()::int AS total_rows, a.id, a.actor_type, a.action, a.target_type, a.target_id, a.details, a.ip, a.request_id, a.created_at, u.display_name AS actor_name
         FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id
         WHERE ($1::text IS NULL OR a.action ILIKE '%' || $1 || '%' OR a.target_id = $1 OR u.display_name ILIKE '%' || $1 || '%')
           AND ($2::text IS NULL OR a.actor_type = $2) AND ($3::timestamptz IS NULL OR a.created_at >= $3) AND ($4::timestamptz IS NULL OR a.created_at < $4)
         ORDER BY a.id DESC LIMIT 1000`,
        [f.q || null, f.actorType ?? null, f.from ?? null, f.to ?? null],
      ),
    );
    return { entries: rows, total: rows[0]?.total_rows ?? 0 };
  });

  app.get("/api/admin/jobs", async (req) => {
    requireStaff(req, ["admin"]);
    const rows = await tx(actorOf(req), (db) =>
      many(db, "SELECT id, type, status, attempts, max_attempts, last_error, run_at, created_at, finished_at FROM jobs WHERE status IN ('failed', 'queued', 'running') ORDER BY id DESC LIMIT 200"),
    );
    return { jobs: rows };
  });

  app.post("/api/admin/jobs/:id/retry", async (req) => {
    requireStaff(req, ["admin"]);
    const { id } = parse(z.object({ id: z.coerce.number().int() }), req.params);
    await tx(actorOf(req), async (db) => {
      const r = await db.query("UPDATE jobs SET status = 'queued', attempts = 0, run_at = now(), last_error = NULL WHERE id = $1 AND status = 'failed'", [id]);
      if (!r.rowCount) throw notFound();
      await audit(db, staffAudit(req, "admin.job.retried", "job", String(id)));
    });
    return { ok: true };
  });
}

export async function health() {
  const started = Date.now();
  let db = "ok";
  try {
    await pool.query("SELECT 1");
  } catch {
    db = "down";
  }
  const dbMs = Date.now() - started;
  const q = await tx(SYSTEM, (d) =>
    one(
      d,
      `SELECT (SELECT count(*) FROM jobs WHERE status = 'queued' AND run_at <= now())::int AS ready,
              (SELECT count(*) FROM jobs WHERE status = 'failed')::int AS failed,
              (SELECT extract(epoch FROM now() - min(run_at)) FROM jobs WHERE status = 'queued' AND run_at <= now())::int AS oldest_ready_sec,
              (SELECT max(finished_at) FROM jobs WHERE status = 'done') AS last_job_done`,
    ),
  ).catch(() => null);
  return { db, dbMs, queue: q, pool: { total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount } };
}
