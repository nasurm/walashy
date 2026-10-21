// Personal data rights (Saudi PDPL): download a copy of your data, and delete your account.
// Deleting anonymises the account rather than erasing every row: completed deals (with their bills of sale) and
// reviews are records other people rely on, so they stay, attached to a nameless account that can't sign in.

import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { audit } from "../lib/audit.js";
import { decrypt } from "../lib/crypto.js";
import { SYSTEM, many, one, tx, type Db } from "../lib/db.js";
import { conflict } from "../lib/errors.js";
import { NOTIFY, notify } from "../lib/i18n.js";
import { rateLimit } from "../lib/ratelimit.js";
import { invalidateCatalog } from "../lib/cache.js";
import { SESSION_COOKIE } from "../lib/sessions.js";
import { noStore, parse, requireUser } from "../http.js";
import { closeOpenProposals } from "./deals.js";

export async function privacyRoutes(app: FastifyInstance) {
  app.get("/api/me/export", async (req, reply) => {
    noStore(reply);
    const u = requireUser(req);
    await rateLimit([{ key: `export:${u.id}:1d`, max: 5, windowSec: 86_400 }], "You can download your data 5 times a day. Try again tomorrow.");
    const data = await tx(SYSTEM, async (db) => {
      const user = await one(
        db,
        `SELECT id, display_name, city, locale, seller_status, created_at, phone_enc, email_enc,
           contact_whatsapp, contact_calls, contact_phone_enc FROM users WHERE id = $1`,
        [u.id],
      );
      const q = (sql: string) => many(db, sql, [u.id]);
      const deals = (side: "buyer" | "seller") =>
        q(
          `SELECT c.id, l.title, c.deal_status AS status, c.quantity, c.agreed_price_cents, l.currency, c.source, c.meetup_place, c.meetup_at,
             c.created_at, c.agreed_at, c.completed_at, c.cancelled_at, c.receipt_code
           FROM conversations c JOIN listings l ON l.id = c.listing_id WHERE c.${side}_id = $1 ORDER BY c.created_at`,
        );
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
          // How buyers may reach you directly, and the number they're given (when it isn't your sign-in mobile).
          directContact: {
            whatsapp: user.contact_whatsapp,
            calls: user.contact_calls,
            number: user.contact_phone_enc ? decrypt(user.contact_phone_enc) : null,
          },
        },
        business: await one(db, "SELECT business_name, cr_number, vat_number, created_at FROM seller_businesses WHERE user_id = $1", [u.id]),
        listings: await q("SELECT id, title, status, condition, price_cents, currency, quantity_total, city, specs, description, created_at, published_at FROM listings WHERE seller_id = $1 ORDER BY created_at"),
        dealsAsBuyer: await deals("buyer"),
        dealsAsSeller: await deals("seller"),
        messagesSent: await q("SELECT conversation_id, kind, body, created_at FROM messages WHERE sender_id = $1 ORDER BY created_at"),
        reviewsWritten: await q("SELECT r.rating, r.body, r.reviewer_role AS as, r.created_at, l.title FROM reviews r JOIN listings l ON l.id = r.listing_id WHERE r.reviewer_id = $1 ORDER BY r.created_at"),
        reviewsReceived: await q("SELECT r.rating, r.body, r.reviewer_role AS from, r.created_at, l.title FROM reviews r JOIN listings l ON l.id = r.listing_id WHERE r.reviewee_id = $1 AND r.hidden_at IS NULL ORDER BY r.created_at"),
        favorites: await q("SELECT l.title, f.created_at FROM favorites f JOIN listings l ON l.id = f.listing_id WHERE f.user_id = $1"),
        savedSearches: await q("SELECT label, query, alerts, created_at FROM saved_searches WHERE user_id = $1 ORDER BY created_at"),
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
    await tx(SYSTEM, async (db) => {
      const b = await blockers(db, u.id);
      // Someone is counting on a reserved deal (a phone held for them, a meetup planned): finish or cancel it first.
      if (b.reservedDeals) throw conflict("Finish or cancel your reserved deals before deleting your account.", b);
      // Deals still being talked about are cancelled, so the other person isn't left waiting.
      const open = await many(
        db,
        `SELECT c.id, c.listing_id, c.buyer_id, c.seller_id, l.title FROM conversations c JOIN listings l ON l.id = c.listing_id
         WHERE (c.buyer_id = $1 OR c.seller_id = $1) AND c.deal_status IN ('open', 'agreed') FOR UPDATE OF c`,
        [u.id],
      );
      for (const c of open) {
        await db.query("SELECT app_deal_release($1)", [c.id]);
        await db.query(
          `UPDATE conversations SET deal_status = 'cancelled', cancelled_at = now(), cancelled_by = $2, cancel_reason = 'Account deleted', updated_at = now()
           WHERE id = $1`,
          [c.id, u.id],
        );
        await closeOpenProposals(db, c.id);
        const other = c.buyer_id === u.id ? c.seller_id : c.buyer_id;
        await notify(db, other, "deal.cancelled", NOTIFY.cancelled, { name: "Walashy", title: c.title, reason: "" }, `/inbox/${c.id}`);
      }
      await db.query(
        "UPDATE listings SET status = 'removed', moderation_note = 'Account deleted', updated_at = now() WHERE seller_id = $1 AND status IN ('draft', 'active', 'paused', 'sold_out', 'expired')",
        [u.id],
      );
      await db.query("UPDATE media SET is_public = false WHERE owner_id = $1", [u.id]);
      await db.query("DELETE FROM favorites WHERE user_id = $1", [u.id]);
      await db.query("DELETE FROM saved_searches WHERE user_id = $1", [u.id]);
      await db.query("DELETE FROM seller_businesses WHERE user_id = $1", [u.id]);
      await db.query("UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL", [u.id]);
      await db.query(
        `UPDATE users SET status = 'deleted', deleted_at = now(), display_name = 'Deleted user', city = NULL,
           phone_hash = NULL, phone_enc = NULL, phone_last4 = NULL, email_hash = NULL, email_enc = NULL,
           contact_whatsapp = false, contact_calls = false, contact_phone_enc = NULL, contact_phone_last4 = NULL,
           totp_secret_enc = NULL, totp_enabled = false, seller_status = 'unverified', updated_at = now()
         WHERE id = $1`,
        [u.id],
      );
      await audit(db, { actorId: u.id, actorType: "user", action: "user.deleted", targetType: "user", targetId: u.id, details: { dealsCancelled: open.length }, ip: req.ip, requestId: req.id });
    });
    invalidateCatalog();
    reply.clearCookie(SESSION_COOKIE, { path: "/" });
    return { ok: true };
  });
}

async function blockers(db: Db, userId: string) {
  const r = await one(
    db,
    `SELECT (SELECT count(*)::int FROM conversations WHERE (buyer_id = $1 OR seller_id = $1) AND deal_status = 'reserved') AS reserved,
            (SELECT count(*)::int FROM conversations WHERE (buyer_id = $1 OR seller_id = $1) AND deal_status IN ('open', 'agreed')) AS open`,
    [userId],
  );
  return { reservedDeals: r.reserved as number, openDeals: r.open as number };
}
