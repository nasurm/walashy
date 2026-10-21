import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { payments } from "../adapters/payments/index.js";
import { redeliverPending, sandboxCloseDispute, sandboxOpenDispute } from "../adapters/payments/sandbox.js";
import { config } from "../config.js";
import { audit } from "../lib/audit.js";
import { invalidateCatalog } from "../lib/cache.js";
import { decrypt, lookupHash } from "../lib/crypto.js";
import { SYSTEM, many, one, pool, tx } from "../lib/db.js";
import { badRequest, conflict, notFound } from "../lib/errors.js";
import { NOTIFY, notify } from "../lib/i18n.js";
import { normalizePhone } from "../lib/phone.js";
import { actorOf, idParam, noStore, parse, requireStaff, type StaffRole } from "../http.js";
import { PAYOUT_CHANGE_HOLD_HOURS } from "./profile.js";
import { coverUrl } from "./admin-insights.js";
import { applyPaymentEvent, requestRefund } from "./commerce.js";

const FINANCE: StaffRole[] = ["finance", "admin"];
const MODERATION: StaffRole[] = ["moderator", "admin"];

/** A refund staff made in the provider's dashboard, settled exactly as a refund webhook would settle it. */
async function settleManualRefund(refundId: string, reference: string) {
  const r = await tx(SYSTEM, (db) =>
    one(db, "SELECT r.amount_cents, p.provider_ref FROM refunds r JOIN payments p ON p.id = r.payment_id WHERE r.id = $1 AND r.status = 'pending'", [refundId]),
  );
  if (!r) throw conflict("This refund is already settled.");
  await applyPaymentEvent({
    id: `manual-refund:${refundId}`,
    type: "refund.succeeded",
    created: Math.floor(Date.now() / 1000),
    data: { ref: r.provider_ref, refund_id: refundId, refund_ref: reference, amount_cents: r.amount_cents },
  });
}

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
          (SELECT count(*) FROM offers WHERE status = 'active')::int AS active_offers,
          (SELECT count(*) FROM orders WHERE created_at > now() - interval '1 day' AND status <> 'cancelled')::int AS orders_today,
          (SELECT coalesce(sum(subtotal_cents + delivery_fee_cents), 0)::bigint FROM orders WHERE paid_at > now() - interval '7 days')::bigint AS gmv_7d_cents,
          (SELECT coalesce(sum(platform_fee_cents), 0)::bigint FROM orders WHERE paid_at > now() - interval '7 days' AND status NOT IN ('refunded', 'cancelled'))::bigint AS fees_7d_cents,
          (SELECT count(*) FROM disputes WHERE status = 'open')::int AS open_disputes,
          (SELECT count(*) FROM support_tickets WHERE status = 'open')::int AS open_support,
          (SELECT count(*) FROM payouts WHERE status IN ('pending', 'on_hold'))::int AS pending_payouts,
          ((SELECT count(*) FROM catalog_brands WHERE needs_review) + (SELECT count(*) FROM catalog_series WHERE needs_review)
            + (SELECT count(*) FROM catalog_models WHERE needs_review))::int AS catalog_review`,
      );
      return {
        counts: c,
        currency: config.CURRENCY,
        health: await health(),
        sandbox: payments.isSandbox,
        // Providers without refund/payout APIs (Paylink): staff record what they did in the provider's dashboard or bank.
        money: { provider: payments.name, manualRefunds: !payments.features.apiRefunds, manualPayouts: !payments.features.apiPayouts },
      };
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
           (SELECT count(*) FROM orders o WHERE o.seller_id = u.id AND o.status NOT IN ('cancelled', 'pending_payment'))::int AS sales,
           (SELECT count(*) FROM orders o WHERE o.buyer_id = u.id AND o.status NOT IN ('cancelled', 'pending_payment'))::int AS purchases,
           (SELECT round(avg(rating)::numeric, 1)::float FROM reviews rv WHERE rv.seller_id = u.id AND rv.hidden_at IS NULL) AS rating,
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
           (SELECT coalesce(sum(i.quantity), 0) FROM order_items i JOIN orders o ON o.id = i.order_id WHERE i.listing_id = l.id AND o.status NOT IN ('cancelled', 'pending_payment'))::int AS sold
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
        await db.query("UPDATE listings SET status = 'removed', moderation_note = $2, auto_accept_enabled = false, updated_at = now() WHERE id = $1", [id, body.note]);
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

  // ---- Offers, orders, payments ----
  app.get("/api/admin/offers", async (req) => {
    requireStaff(req);
    const rows = await tx(actorOf(req), (db) =>
      many(
        db,
        `SELECT count(*) OVER()::int AS total_rows, o.id, o.status, o.quantity, o.unit_price_cents, o.currency, o.min_condition, o.delivery_mode, o.city, o.expires_at, o.created_at,
           o.accepted_by, p.brand || ' ' || p.model AS product, u.display_name AS buyer_name
         FROM offers o JOIN products p ON p.id = o.product_id JOIN users u ON u.id = o.buyer_id ORDER BY o.created_at DESC LIMIT 1000`,
      ),
    );
    return { offers: rows, total: rows[0]?.total_rows ?? 0 };
  });

  app.get("/api/admin/orders", async (req) => {
    requireStaff(req);
    const { status } = parse(z.object({ status: z.string().optional() }), req.query);
    const rows = await tx(actorOf(req), (db) =>
      many(
        db,
        `SELECT count(*) OVER()::int AS total_rows, o.id, o.status, o.fulfillment, o.subtotal_cents, o.delivery_fee_cents, o.platform_fee_cents, o.seller_net_cents, o.currency,
           o.created_at, o.paid_at, o.offer_id IS NOT NULL AS from_offer, b.display_name AS buyer_name, s.display_name AS seller_name,
           o.payment_id, (SELECT string_agg(i.quantity || ' × ' || i.title, ', ') FROM order_items i WHERE i.order_id = o.id) AS items,
           (SELECT coalesce(sum(amount_cents), 0)::int FROM refunds r WHERE r.order_id = o.id AND r.status = 'succeeded') AS refunded_cents
         FROM orders o JOIN users b ON b.id = o.buyer_id JOIN users s ON s.id = o.seller_id
         WHERE ($1::text IS NULL OR o.status = $1) ORDER BY o.created_at DESC LIMIT 1000`,
        [status ?? null],
      ),
    );
    return { orders: rows, total: rows[0]?.total_rows ?? 0 };
  });

  app.get("/api/admin/payments", async (req) => {
    requireStaff(req, [...FINANCE, "support"]);
    return tx(actorOf(req), async (db) => ({
      provider: { name: payments.name, sandbox: payments.isSandbox, features: payments.features },
      payments: await many(
        db,
        `SELECT p.id, p.provider, p.provider_ref, p.purpose, p.capture_method, p.amount_cents, p.amount_captured_cents, p.amount_refunded_cents,
           p.currency, p.status, p.failure_reason, p.created_at, p.updated_at, u.display_name AS payer_name
         FROM payments p JOIN users u ON u.id = p.payer_id ORDER BY p.created_at DESC LIMIT 200`,
      ),
      events: await many(db, "SELECT id, provider, event_id, type, received_at, processed_at, error FROM payment_events ORDER BY id DESC LIMIT 100"),
      refunds: await many(db, "SELECT * FROM refunds ORDER BY created_at DESC LIMIT 100"),
      disputes: await many(db, "SELECT * FROM disputes ORDER BY created_at DESC LIMIT 100"),
      payouts: await many(
        db,
        "SELECT po.*, u.display_name AS seller_name FROM payouts po JOIN users u ON u.id = po.seller_id ORDER BY po.created_at DESC LIMIT 100",
      ),
    }));
  });

  app.post("/api/admin/orders/:id/refund", async (req) => {
    requireStaff(req, FINANCE);
    const { id } = parse(idParam, req.params);
    const body = parse(
      z.object({
        amountCents: z.number().int().min(1),
        reason: z.string().trim().min(3).max(300),
        // Manual providers: the refund was already made in the provider's dashboard; record and settle it in one step.
        reference: z.string().trim().min(2).max(100).optional(),
      }),
      req.body,
    );
    const r = await tx(actorOf(req), async (db) => {
      const o = await one(db, "SELECT o.*, p.provider_ref, p.status AS payment_status FROM orders o JOIN payments p ON p.id = o.payment_id WHERE o.id = $1", [id]);
      if (!o) throw notFound();
      if (!["succeeded", "partially_refunded"].includes(o.payment_status)) throw conflict("Only captured payments can be refunded.");
      const already = (await one(db, "SELECT coalesce(sum(amount_cents), 0)::int AS s FROM refunds WHERE order_id = $1 AND status IN ('pending', 'succeeded')", [id])).s;
      const max = o.subtotal_cents + o.delivery_fee_cents - already;
      if (body.amountCents > max) throw badRequest(`You can refund at most ${max / 100} ${o.currency} for this order.`);
      const refund = await one(
        db,
        "INSERT INTO refunds (payment_id, order_id, amount_cents, reason, requested_by) VALUES ($1, $2, $3, $4, $5) RETURNING id",
        [o.payment_id, id, body.amountCents, body.reason, req.user!.id],
      );
      await audit(db, staffAudit(req, "admin.refund.requested", "order", id, { refundId: refund.id, amountCents: body.amountCents, reason: body.reason, reference: body.reference }));
      return { refundId: refund.id, ref: o.provider_ref };
    });
    // Provider call after commit; the refund.* webhook settles the refund and order state. Without a refund API
    // (Paylink) it stays pending until staff refund in the provider's dashboard and confirm it, or settles now
    // when they already did and gave the reference.
    const manual = !payments.features.apiRefunds;
    if (manual && body.reference) await settleManualRefund(r.refundId, body.reference);
    else await requestRefund(r.ref, body.amountCents, r.refundId);
    return { ok: true, refundId: r.refundId, manual, settled: manual && !!body.reference };
  });

  // Staff refunded in the provider's dashboard: settle it here exactly as a refund webhook would.
  app.post("/api/admin/refunds/:id/confirm", async (req) => {
    requireStaff(req, FINANCE);
    const { id } = parse(idParam, req.params);
    const { reference } = parse(z.object({ reference: z.string().trim().min(2).max(100) }), req.body);
    if (payments.features.apiRefunds) throw badRequest("Refunds are settled by the payment provider automatically.");
    await tx(actorOf(req), async (db) => {
      const row = await one(db, "SELECT status, amount_cents FROM refunds WHERE id = $1", [id]);
      if (!row) throw notFound();
      if (row.status !== "pending") throw conflict("This refund is already settled.");
      await audit(db, staffAudit(req, "admin.refund.confirmed", "refund", id, { reference, amountCents: row.amount_cents }));
    });
    await settleManualRefund(id, reference);
    return { ok: true };
  });

  // Payouts by bank transfer (providers without a payout API): the seller's account, then marking it sent.
  app.get("/api/admin/payouts/:id/bank", async (req) => {
    requireStaff(req, FINANCE);
    const { id } = parse(idParam, req.params);
    return tx(actorOf(req), async (db) => {
      const po = await one(db, "SELECT po.*, u.payout_enc, u.payout_changed_at FROM payouts po JOIN users u ON u.id = po.seller_id WHERE po.id = $1", [id]);
      if (!po) throw notFound();
      if (!po.payout_enc) throw conflict("This seller hasn't added bank details yet. Ask them to add an IBAN in their account.");
      await audit(db, staffAudit(req, "admin.payout.bank_viewed", "payout", id));
      const bank = JSON.parse(decrypt(po.payout_enc)) as { holderName: string; iban: string; bankCode: string };
      // A recently changed IBAN is shown with its hold, so staff can check with the seller before sending money.
      const holdUntil = po.payout_changed_at ? new Date(new Date(po.payout_changed_at).getTime() + PAYOUT_CHANGE_HOLD_HOURS * 3_600_000) : null;
      return {
        holderName: bank.holderName, iban: bank.iban, bankCode: bank.bankCode, amountCents: po.amount_cents, currency: po.currency,
        ibanChangedAt: po.payout_changed_at, holdUntil: holdUntil && holdUntil > new Date() ? holdUntil.toISOString() : null,
      };
    });
  });

  app.post("/api/admin/payouts/:id/mark-paid", async (req) => {
    requireStaff(req, FINANCE);
    const { id } = parse(idParam, req.params);
    const { reference } = parse(z.object({ reference: z.string().trim().min(2).max(100) }), req.body);
    if (payments.features.apiPayouts) throw badRequest("Payouts are sent by the payment provider automatically.");
    await tx(actorOf(req), async (db) => {
      const po = await one(
        db,
        `UPDATE payouts po SET status = 'paid', provider_ref = $2, updated_at = now()
         FROM orders o, users u WHERE po.id = $1 AND o.id = po.order_id AND u.id = po.seller_id AND po.status = 'pending' AND o.status = 'completed'
           AND (u.payout_changed_at IS NULL OR u.payout_changed_at < now() - make_interval(hours => $3)) RETURNING po.*`,
        [id, reference, PAYOUT_CHANGE_HOLD_HOURS],
      );
      if (!po) {
        const held = await one(db, "SELECT 1 FROM payouts po JOIN users u ON u.id = po.seller_id WHERE po.id = $1 AND u.payout_changed_at >= now() - make_interval(hours => $2)", [id, PAYOUT_CHANGE_HOLD_HOURS]);
        if (held) throw conflict("Payouts to a new bank account wait 72 hours after the change.");
        throw conflict("Only pending payouts for completed orders can be marked paid.");
      }
      await audit(db, staffAudit(req, "admin.payout.marked_paid", "payout", id, { reference, amountCents: po.amount_cents }));
    });
    return { ok: true };
  });

  // Sandbox-only tools so disputes and webhook retries can be exercised locally.
  app.post("/api/admin/payments/:id/simulate-dispute", async (req) => {
    requireStaff(req, FINANCE);
    if (!payments.isSandbox) throw badRequest("Only available in the sandbox.");
    const { id } = parse(idParam, req.params);
    const p = await tx(actorOf(req), (db) => one(db, "SELECT provider_ref, amount_captured_cents, status FROM payments WHERE id = $1", [id]));
    if (!p || p.status !== "succeeded") throw conflict("Only captured payments can be disputed.");
    const ref = await sandboxOpenDispute(p.provider_ref, p.amount_captured_cents);
    await tx(actorOf(req), (db) => audit(db, staffAudit(req, "admin.sandbox.dispute_opened", "payment", id)));
    return { ok: true, disputeRef: ref };
  });

  app.post("/api/admin/disputes/:id/simulate-close", async (req) => {
    requireStaff(req, FINANCE);
    if (!payments.isSandbox) throw badRequest("Only available in the sandbox.");
    const { id } = parse(idParam, req.params);
    const { outcome } = parse(z.object({ outcome: z.enum(["won", "lost"]) }), req.body);
    const d = await tx(actorOf(req), (db) =>
      one(db, "SELECT d.provider_ref, p.provider_ref AS payment_ref FROM disputes d JOIN payments p ON p.id = d.payment_id WHERE d.id = $1 AND d.status = 'open'", [id]),
    );
    if (!d) throw notFound();
    await sandboxCloseDispute(d.payment_ref, d.provider_ref, outcome);
    await tx(actorOf(req), (db) => audit(db, staffAudit(req, "admin.sandbox.dispute_closed", "dispute", id, { outcome })));
    return { ok: true };
  });

  app.post("/api/admin/webhooks/redeliver", async (req) => {
    requireStaff(req, FINANCE);
    if (!payments.isSandbox) throw badRequest("Only available in the sandbox.");
    const n = await redeliverPending(0);
    await tx(actorOf(req), (db) => audit(db, staffAudit(req, "admin.webhooks.redelivered", "payment_events", "-", { delivered: n })));
    return { delivered: n };
  });

  // ---- Settings (fees, AI) ----
  app.get("/api/admin/settings", async (req) => {
    requireStaff(req);
    const rows = await tx(actorOf(req), (db) => many(db, "SELECT key, value, updated_at FROM settings ORDER BY key"));
    const aiToday = await tx(actorOf(req), (db) =>
      one(db, "SELECT coalesce(sum(cost_microusd), 0)::bigint AS cost, count(*)::int AS calls FROM ai_usage WHERE created_at > date_trunc('day', now())"),
    );
    return {
      settings: Object.fromEntries(rows.map((r) => [r.key, r.value])),
      ai: { provider: config.AI_PROVIDER, model: config.AI_PROVIDER === "claude" ? config.AI_MODEL : null, todayCostMicroUsd: aiToday.cost, todayCalls: aiToday.calls },
      payments: { provider: payments.name, sandbox: payments.isSandbox, currency: config.CURRENCY },
    };
  });

  app.put("/api/admin/settings/:key", async (req) => {
    requireStaff(req, ["admin"]);
    const { key } = parse(z.object({ key: z.enum(["fees", "ai"]) }), req.params);
    const value =
      key === "fees"
        ? parse(z.object({ percent_bps: z.number().int().min(0).max(3000), fixed_cents: z.number().int().min(0).max(100_000) }), req.body)
        : parse(z.object({ enabled: z.boolean(), daily_budget_cents: z.number().int().min(0).max(1_000_000), user_daily_limit: z.number().int().min(0).max(1000) }), req.body);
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
              (SELECT max(finished_at) FROM jobs WHERE status = 'done') AS last_job_done,
              (SELECT count(*) FROM payment_events WHERE processed_at IS NULL)::int AS unprocessed_events,
              (SELECT count(*) FROM sandbox_events WHERE delivered_at IS NULL)::int AS undelivered_webhooks`,
    ),
  ).catch(() => null);
  return { db, dbMs, queue: q, pool: { total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount } };
}
