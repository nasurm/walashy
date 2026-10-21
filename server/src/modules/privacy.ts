// Personal data rights (Saudi PDPL): download a copy of your data, and delete your account.
// Deleting anonymises the account rather than erasing every row: orders, payments, refunds and reviews are records
// the law makes us keep, so they stay, attached to a nameless account that can't sign in.

import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { payments } from "../adapters/payments/index.js";
import { audit } from "../lib/audit.js";
import { decrypt } from "../lib/crypto.js";
import { SYSTEM, many, one, tx } from "../lib/db.js";
import { conflict } from "../lib/errors.js";
import { rateLimit } from "../lib/ratelimit.js";
import { invalidateCatalog } from "../lib/cache.js";
import { SESSION_COOKIE } from "../lib/sessions.js";
import { noStore, parse, requireUser } from "../http.js";

const OPEN_ORDER = "('pending_payment', 'paid', 'shipped', 'ready_for_pickup', 'disputed')";

export async function privacyRoutes(app: FastifyInstance) {
  app.get("/api/me/export", async (req, reply) => {
    noStore(reply);
    const u = requireUser(req);
    await rateLimit([{ key: `export:${u.id}:1d`, max: 5, windowSec: 86_400 }], "You can download your data 5 times a day. Try again tomorrow.");
    const data = await tx(SYSTEM, async (db) => {
      const user = await one(
        db,
        "SELECT id, display_name, city, locale, seller_status, created_at, phone_enc, email_enc, address_enc, iban_last4, payout_enc FROM users WHERE id = $1",
        [u.id],
      );
      const payout = user.payout_enc ? (JSON.parse(decrypt(user.payout_enc)) as { holderName: string; bankCode: string }) : null;
      const q = (sql: string) => many(db, sql, [u.id]);
      return {
        exportedAt: new Date().toISOString(),
        account: {
          id: user.id,
          displayName: user.display_name,
          city: user.city,
          language: user.locale,
          sellerStatus: user.seller_status,
          memberSince: user.created_at,
          phone: user.phone_enc ? decrypt(user.phone_enc) : null,
          email: user.email_enc ? decrypt(user.email_enc) : null,
          address: user.address_enc ? JSON.parse(decrypt(user.address_enc)) : null,
          // The full IBAN isn't included, so a lost file can't expose it; you have it in your bank app.
          payoutAccount: payout ? { holderName: payout.holderName, bankCode: payout.bankCode, ibanLast4: user.iban_last4 } : null,
        },
        business: await one(db, "SELECT business_name, cr_number, vat_number, created_at FROM seller_businesses WHERE user_id = $1", [u.id]),
        listings: await q("SELECT id, title, status, condition, price_cents, currency, quantity_total, city, specs, description, created_at, published_at FROM listings WHERE seller_id = $1 ORDER BY created_at"),
        ordersAsBuyer: await q(
          `SELECT o.id, o.status, o.subtotal_cents, o.delivery_fee_cents, o.currency, o.delivery_address, o.created_at, o.paid_at, o.completed_at,
             (SELECT json_agg(json_build_object('title', i.title, 'quantity', i.quantity, 'unitPriceCents', i.unit_price_cents)) FROM order_items i WHERE i.order_id = o.id) AS items
           FROM orders o WHERE o.buyer_id = $1 ORDER BY o.created_at`,
        ),
        ordersAsSeller: await q(
          `SELECT o.id, o.status, o.subtotal_cents, o.platform_fee_cents, o.seller_net_cents, o.currency, o.created_at, o.paid_at, o.completed_at,
             (SELECT json_agg(json_build_object('title', i.title, 'quantity', i.quantity, 'unitPriceCents', i.unit_price_cents)) FROM order_items i WHERE i.order_id = o.id) AS items
           FROM orders o WHERE o.seller_id = $1 ORDER BY o.created_at`,
        ),
        payouts: await q("SELECT id, amount_cents, currency, status, available_at, created_at FROM payouts WHERE seller_id = $1 ORDER BY created_at"),
        offers: await q("SELECT o.id, p.brand || ' ' || p.model AS product, o.quantity, o.unit_price_cents, o.currency, o.status, o.created_at FROM offers o JOIN products p ON p.id = o.product_id WHERE o.buyer_id = $1 ORDER BY o.created_at"),
        messagesSent: await q("SELECT conversation_id, body, created_at FROM messages WHERE sender_id = $1 ORDER BY created_at"),
        reviewsWritten: await q("SELECT r.rating, r.body, r.created_at, l.title FROM reviews r JOIN listings l ON l.id = r.listing_id WHERE r.buyer_id = $1 ORDER BY r.created_at"),
        favorites: await q("SELECT l.title, f.created_at FROM favorites f JOIN listings l ON l.id = f.listing_id WHERE f.user_id = $1"),
        helpRequests: await q(
          `SELECT t.ref_no, t.kind, t.reason, t.subject, t.status, t.created_at,
             (SELECT json_agg(json_build_object('from', m.author_role, 'body', m.body, 'at', m.created_at) ORDER BY m.created_at) FROM support_messages m WHERE m.ticket_id = t.id) AS messages
           FROM support_tickets t WHERE t.user_id = $1 ORDER BY t.created_at`,
        ),
      };
    });
    await tx(SYSTEM, (db) => audit(db, { actorId: u.id, actorType: "user", action: "user.data_exported", targetType: "user", targetId: u.id, ip: req.ip, requestId: req.id }));
    reply.header("Content-Disposition", `attachment; filename="walashy-my-data-${new Date().toISOString().slice(0, 10)}.json"`);
    reply.type("application/json; charset=utf-8");
    return JSON.stringify(data, null, 2);
  });

  // What still stands in the way of deleting, so the app can say so before asking for confirmation.
  app.get("/api/me/delete-check", async (req, reply) => {
    noStore(reply);
    const u = requireUser(req);
    return tx(SYSTEM, (db) => blockers(db, u.id));
  });

  app.post("/api/me/delete", async (req, reply) => {
    noStore(reply);
    const u = requireUser(req);
    parse(z.object({ confirm: z.literal("DELETE", { error: "Type DELETE to confirm." }) }), req.body);
    if (u.staffRole) throw conflict("Staff accounts are closed by an admin.");
    const refs = await tx(SYSTEM, async (db) => {
      const b = await blockers(db, u.id);
      if (b.openOrders || b.pendingPayouts) throw conflict("Finish your open orders and payouts before deleting your account.", b);
      // Offers still open are withdrawn, and their card holds released after commit.
      const offers = await many(
        db,
        `UPDATE offers SET status = 'cancelled', updated_at = now() WHERE buyer_id = $1 AND status IN ('active', 'pending_authorization')
         RETURNING (SELECT provider_ref FROM payments WHERE id = payment_id) AS ref`,
        [u.id],
      );
      await db.query("UPDATE listings SET status = 'removed', moderation_note = 'Account deleted', updated_at = now() WHERE seller_id = $1 AND status IN ('draft', 'active', 'paused', 'sold_out')", [u.id]);
      await db.query("UPDATE media SET is_public = false WHERE owner_id = $1", [u.id]);
      await db.query("DELETE FROM favorites WHERE user_id = $1", [u.id]);
      await db.query("DELETE FROM seller_businesses WHERE user_id = $1", [u.id]);
      await db.query("UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL", [u.id]);
      await db.query(
        `UPDATE users SET status = 'deleted', deleted_at = now(), display_name = 'Deleted user', city = NULL,
           phone_hash = NULL, phone_enc = NULL, phone_last4 = NULL, email_hash = NULL, email_enc = NULL,
           address_enc = NULL, payout_enc = NULL, iban_last4 = NULL, pay_mobile_enc = NULL,
           totp_secret_enc = NULL, totp_enabled = false, seller_status = 'unverified', updated_at = now()
         WHERE id = $1`,
        [u.id],
      );
      await audit(db, { actorId: u.id, actorType: "user", action: "user.deleted", targetType: "user", targetId: u.id, ip: req.ip, requestId: req.id });
      return offers.map((o) => o.ref).filter(Boolean) as string[];
    });
    for (const ref of refs) await payments.cancel(ref).catch(() => {});
    invalidateCatalog();
    reply.clearCookie(SESSION_COOKIE, { path: "/" });
    return { ok: true };
  });
}

async function blockers(db: Parameters<Parameters<typeof tx>[1]>[0], userId: string) {
  const r = await one(
    db,
    `SELECT (SELECT count(*)::int FROM orders WHERE (buyer_id = $1 OR seller_id = $1) AND status IN ${OPEN_ORDER}) AS open_orders,
            (SELECT count(*)::int FROM payouts WHERE seller_id = $1 AND status IN ('pending', 'on_hold', 'in_transit')) AS pending_payouts`,
    [userId],
  );
  return { openOrders: r.open_orders as number, pendingPayouts: r.pending_payouts as number };
}
