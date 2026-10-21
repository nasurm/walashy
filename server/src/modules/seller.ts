import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { publicMediaUrl, signMediaUrl } from "../adapters/storage/index.js";
import { audit } from "../lib/audit.js";
import { invalidateCatalog } from "../lib/cache.js";
import { SYSTEM, many, one, tx } from "../lib/db.js";
import { AppError, badRequest, conflict, notFound } from "../lib/errors.js";
import { guideKey, priceGuides, verdict } from "../lib/price-guide.js";
import { rateLimit } from "../lib/ratelimit.js";
import { track } from "../lib/track.js";
import { trustOf } from "../lib/trust.js";
import { actorOf, idParam, noStore, parse, requireUser } from "../http.js";
import { syncListingStatus } from "./deals.js";
import { buildTitle } from "./listing-rules.js";
import { expiryFromNow } from "./listings.js";

// Seller tools: one dashboard for everything a seller has on Walashy (what's live, what people do with it,
// which deals need them), per-listing insights with concrete tips, and the free tools to sell faster:
// a daily bump to the top, and marking units sold outside Walashy.

const BUMP_EVERY_HOURS = 24;
const LEAD_KINDS = "('chat', 'whatsapp', 'call')";
/** Event days are Saudi calendar days. */
const TODAY = "(now() AT TIME ZONE 'Asia/Riyadh')::date";

const nextBumpAt = (l: { bumped_at: Date | null; published_at: Date | null }) => {
  const last = l.bumped_at ?? l.published_at;
  return last ? new Date(new Date(last).getTime() + BUMP_EVERY_HOURS * 3600_000) : null;
};

export async function sellerRoutes(app: FastifyInstance) {
  app.get("/api/seller/dashboard", async (req, reply) => {
    noStore(reply);
    const u = requireUser(req);
    const data = await tx(actorOf(req), async (db) => {
      const totals = await one(
        db,
        `SELECT
           (SELECT count(*)::int FROM listings WHERE seller_id = $1 AND status = 'active') AS active,
           (SELECT count(*)::int FROM listings WHERE seller_id = $1 AND status = 'reserved') AS reserved,
           (SELECT count(*)::int FROM listings WHERE seller_id = $1 AND status = 'draft') AS drafts,
           (SELECT count(*)::int FROM listings WHERE seller_id = $1 AND status = 'expired') AS expired,
           (SELECT count(*)::int FROM listing_events WHERE seller_id = $1 AND kind = 'view' AND day > ${TODAY} - 7) AS views7d,
           (SELECT count(*)::int FROM listing_events WHERE seller_id = $1 AND kind = 'view' AND day > ${TODAY} - 30) AS views30d,
           (SELECT count(*)::int FROM listing_events WHERE seller_id = $1 AND kind = 'save' AND day > ${TODAY} - 30) AS saves30d,
           (SELECT count(*)::int FROM listing_events WHERE seller_id = $1 AND kind IN ${LEAD_KINDS} AND day > ${TODAY} - 30) AS leads30d,
           (SELECT count(*)::int FROM conversations WHERE seller_id = $1 AND deal_status IN ('open', 'agreed', 'reserved')) AS deals_open,
           (SELECT count(*)::int FROM conversations WHERE seller_id = $1 AND deal_status = 'completed' AND completed_at > now() - interval '30 days') AS sold30d,
           (SELECT coalesce(sum(agreed_price_cents * quantity), 0)::bigint FROM conversations
              WHERE seller_id = $1 AND deal_status = 'completed' AND completed_at > now() - interval '30 days') AS sold30d_cents`,
        [u.id],
      );
      const listings = await many(
        db,
        `SELECT l.id, l.status, l.category, l.title, l.specs, l.price_cents, l.currency, l.condition, l.product_id, l.quantity_available, l.quantity_total,
           l.created_at, l.published_at, l.bumped_at, l.expires_at, l.view_count,
           (SELECT m.id FROM media m WHERE m.listing_id = l.id AND m.kind = 'photo' ORDER BY m.position, m.created_at LIMIT 1) AS cover_id,
           (SELECT count(*)::int FROM listing_events e WHERE e.listing_id = l.id AND e.kind = 'save') AS saves,
           (SELECT count(*)::int FROM listing_events e WHERE e.listing_id = l.id AND e.kind = 'view' AND e.day > ${TODAY} - 7) AS views7d,
           (SELECT count(*)::int FROM listing_events e WHERE e.listing_id = l.id AND e.kind IN ${LEAD_KINDS}) AS leads,
           (SELECT count(*)::int FROM conversations c WHERE c.listing_id = l.id AND c.deal_status IN ('open', 'agreed', 'reserved')) AS open_deals
         FROM listings l WHERE l.seller_id = $1 AND l.status <> 'removed' ORDER BY (l.status = 'draft') DESC, coalesce(l.bumped_at, l.published_at, l.created_at) DESC`,
        [u.id],
      );
      // Deals that are waiting on this seller, most urgent first.
      const waiting = await many(
        db,
        `SELECT c.id, c.deal_status, c.last_message_at, c.buyer_confirmed_at, c.seller_confirmed_at, l.title, coalesce(b.display_name, '—') AS buyer_name,
           last.sender_id AS last_sender, last.kind AS last_kind,
           EXISTS (SELECT 1 FROM messages p WHERE p.conversation_id = c.id AND p.kind = 'proposal' AND p.meta->>'status' = 'open' AND p.sender_id = c.buyer_id) AS price_waiting
         FROM conversations c JOIN listings l ON l.id = c.listing_id LEFT JOIN public_profiles b ON b.id = c.buyer_id
         LEFT JOIN LATERAL (SELECT sender_id, kind FROM messages WHERE conversation_id = c.id ORDER BY created_at DESC LIMIT 1) last ON true
         WHERE c.seller_id = $1 AND c.deal_status IN ('open', 'agreed', 'reserved')
         ORDER BY c.last_message_at DESC LIMIT 50`,
        [u.id],
      );
      return { totals, listings, waiting };
    });
    const { guides, trust } = await tx(SYSTEM, async (db) => ({
      guides: await priceGuides(
        db,
        data.listings.filter((l) => l.product_id).map((l) => ({ productId: l.product_id, condition: l.condition, excludeListingId: l.id })),
      ),
      trust: (await trustOf(db, [u.id])).get(u.id)!,
    }));
    const needs = data.waiting
      .map((w) => ({
        conversationId: w.id,
        listingTitle: w.title,
        buyerName: w.buyer_name,
        at: w.last_message_at,
        needs: w.price_waiting
          ? "answer_price"
          : w.buyer_confirmed_at && !w.seller_confirmed_at
            ? "confirm_handover"
            : w.last_sender && w.last_sender !== u.id
              ? "reply"
              : null,
      }))
      .filter((w) => w.needs);
    return {
      totals: { ...data.totals, needsYou: needs.length },
      needs: needs.slice(0, 10),
      trust,
      listings: data.listings.map((l) => ({
        id: l.id,
        status: l.status,
        title: l.title || buildTitle(l.category, l.specs) || `New ${l.category} listing`,
        priceCents: l.price_cents,
        currency: l.currency,
        quantityAvailable: l.quantity_available,
        quantityTotal: l.quantity_total,
        coverUrl: l.cover_id ? signMediaUrl(l.cover_id, "thumb") : null,
        views: l.view_count,
        views7d: l.views7d,
        saves: l.saves,
        leads: l.leads,
        openDeals: l.open_deals,
        expiresAt: l.expires_at,
        bumpAvailableAt: l.status === "active" ? nextBumpAt(l) : null,
        priceVerdict: l.product_id && l.price_cents ? verdict(l.price_cents, guides.get(guideKey(l.product_id, l.condition, l.id)) ?? null) : null,
        createdAt: l.created_at,
      })),
    };
  });

  app.get("/api/listings/:id/insights", async (req, reply) => {
    noStore(reply);
    const u = requireUser(req);
    const { id } = parse(idParam, req.params);
    const data = await tx(actorOf(req), async (db) => {
      const l = await one(db, "SELECT * FROM listings WHERE id = $1 AND seller_id = $2 AND status <> 'removed'", [id, u.id]);
      if (!l) throw notFound("Listing not found.");
      const counts = await one(
        db,
        `SELECT
           count(*) FILTER (WHERE kind = 'view')::int AS views,
           count(*) FILTER (WHERE kind = 'save')::int AS saves,
           count(*) FILTER (WHERE kind = 'chat')::int AS chats,
           count(*) FILTER (WHERE kind = 'whatsapp')::int AS whatsapp,
           count(*) FILTER (WHERE kind = 'call')::int AS calls,
           count(*) FILTER (WHERE kind = 'share')::int AS shares,
           count(*) FILTER (WHERE kind = 'view' AND day > ${TODAY} - 7)::int AS views7d
         FROM listing_events WHERE listing_id = $1`,
        [id],
      );
      // The last 14 days, one point per day, zeros included.
      const series = await many(
        db,
        `SELECT d::date AS day,
           (SELECT count(*)::int FROM listing_events e WHERE e.listing_id = $1 AND e.day = d::date AND e.kind = 'view') AS views,
           (SELECT count(*)::int FROM listing_events e WHERE e.listing_id = $1 AND e.day = d::date AND e.kind IN ${LEAD_KINDS}) AS leads
         FROM generate_series((now() AT TIME ZONE 'Asia/Riyadh')::date - 13, (now() AT TIME ZONE 'Asia/Riyadh')::date, interval '1 day') d ORDER BY d`,
        [id],
      );
      const deals = await many(
        db,
        `SELECT c.id, c.deal_status, c.quantity, c.agreed_price_cents, c.last_message_at, c.source, c.seller_confirmed_at, c.buyer_confirmed_at,
           coalesce(b.display_name, '—') AS buyer_name
         FROM conversations c LEFT JOIN public_profiles b ON b.id = c.buyer_id WHERE c.listing_id = $1 ORDER BY c.last_message_at DESC LIMIT 50`,
        [id],
      );
      const photos = (await one(db, "SELECT count(*)::int AS n FROM media WHERE listing_id = $1 AND kind = 'photo'", [id])).n;
      const contact = await one(db, "SELECT contact_whatsapp, contact_calls FROM users WHERE id = $1", [u.id]);
      const cover = await one(db, "SELECT id FROM media WHERE listing_id = $1 AND kind = 'photo' ORDER BY position, created_at LIMIT 1", [id]);
      return { l, counts, series, deals, photos, contact, cover };
    });
    const { l, counts, series, deals, photos, contact, cover } = data;
    const market = l.product_id
      ? await tx(SYSTEM, async (db) => {
          const guide = (await priceGuides(db, [{ productId: l.product_id, condition: l.condition, excludeListingId: id }])).get(guideKey(l.product_id, l.condition, id)) ?? null;
          const rank = await one(
            db,
            // Where this price sits among the same phone's live listings: 1 = cheapest.
            `SELECT count(*) FILTER (WHERE price_cents < $2 AND id <> $3)::int + 1 AS position, count(*) FILTER (WHERE id <> $3)::int + 1 AS of
             FROM listings WHERE product_id = $1 AND status = 'active'`,
            [l.product_id, l.price_cents, id],
          );
          return { guide, rank };
        })
      : { guide: null, rank: null };
    const bumpAt = nextBumpAt(l);
    const canBump = l.status === "active" && (!bumpAt || bumpAt.getTime() <= Date.now());
    const expiresInDays = l.expires_at ? Math.ceil((new Date(l.expires_at).getTime() - Date.now()) / 86_400_000) : null;
    const v = l.price_cents ? verdict(l.price_cents, market.guide) : null;
    // Concrete, ordered advice. Codes are stable; the app words them.
    const tips: { code: string; value?: number }[] = [];
    if (v === "high" && market.guide) tips.push({ code: "price_high", value: market.guide.highCents });
    if (photos < 4) tips.push({ code: "more_photos", value: photos });
    if ((l.description ?? "").trim().length < 40) tips.push({ code: "describe" });
    if (!contact.contact_whatsapp && !contact.contact_calls) tips.push({ code: "enable_whatsapp" });
    if (canBump && counts.views7d < 20) tips.push({ code: "bump" });
    if (l.status === "active" && expiresInDays != null && expiresInDays <= 5) tips.push({ code: "expiring", value: expiresInDays });
    if (l.status === "expired") tips.push({ code: "renew" });
    return {
      listing: {
        id: l.id,
        title: l.title,
        status: l.status,
        priceCents: l.price_cents,
        wasCents: l.previous_price_cents > l.price_cents ? l.previous_price_cents : null,
        negotiable: l.negotiable,
        currency: l.currency,
        condition: l.condition,
        quantityAvailable: l.quantity_available,
        quantityTotal: l.quantity_total,
        publishedAt: l.published_at,
        expiresAt: l.expires_at,
        coverUrl: cover ? signMediaUrl(cover.id, "thumb") : null,
        publicCoverUrl: cover && ["active", "reserved", "sold_out"].includes(l.status) ? publicMediaUrl(cover.id, "thumb") : null,
      },
      totals: { ...counts, totalViews: l.view_count, leads: counts.chats + counts.whatsapp + counts.calls },
      series,
      deals: deals.map((d) => ({
        id: d.id,
        status: d.deal_status,
        quantity: d.quantity,
        agreedPriceCents: d.agreed_price_cents,
        buyerName: d.buyer_name,
        source: d.source,
        lastMessageAt: d.last_message_at,
        awaiting: d.deal_status !== "completed" && d.deal_status !== "cancelled" && d.buyer_confirmed_at && !d.seller_confirmed_at ? "you" : d.seller_confirmed_at && !d.buyer_confirmed_at ? "buyer" : null,
      })),
      market: { guide: market.guide, verdict: v, rank: market.rank },
      bump: { canBump, availableAt: bumpAt },
      tips,
    };
  });

  // A free bump: back to the top of "newest" once a day, and another full listing period.
  app.post("/api/listings/:id/bump", async (req) => {
    const u = requireUser(req);
    const { id } = parse(idParam, req.params);
    return tx(actorOf(req), async (db) => {
      const l = await one(db, "SELECT id, status, bumped_at, published_at FROM listings WHERE id = $1 AND seller_id = $2 FOR UPDATE", [id, u.id]);
      if (!l) throw notFound("Listing not found.");
      if (l.status !== "active") throw conflict("Only live listings can be moved to the top.");
      const at = nextBumpAt(l);
      if (at && at.getTime() > Date.now()) throw new AppError(429, "bump_cooldown", "You can move a listing to the top once a day.", { availableAt: at, retryAfter: Math.ceil((at.getTime() - Date.now()) / 1000) });
      const r = await one(db, "UPDATE listings SET bumped_at = now(), expires_at = $2, updated_at = now() WHERE id = $1 RETURNING bumped_at, expires_at", [id, expiryFromNow()]);
      await audit(db, { actorId: u.id, actorType: "user", action: "listing.bumped", targetType: "listing", targetId: id, ip: req.ip, requestId: req.id });
      invalidateCatalog();
      return { ok: true, bumpedAt: r.bumped_at, expiresAt: r.expires_at, nextBumpAt: nextBumpAt({ bumped_at: r.bumped_at, published_at: null }) };
    });
  });

  // Sold to someone who never used Walashy: take the units off without a deal.
  app.post("/api/listings/:id/sold-elsewhere", async (req) => {
    const u = requireUser(req);
    const { id } = parse(idParam, req.params);
    const { quantity } = parse(z.object({ quantity: z.number().int().min(1).max(10_000).default(1) }), req.body);
    return tx(actorOf(req), async (db) => {
      const l = await one(db, "SELECT id, status, quantity_available FROM listings WHERE id = $1 AND seller_id = $2 FOR UPDATE", [id, u.id]);
      if (!l) throw notFound("Listing not found.");
      if (!["active", "reserved", "paused", "expired"].includes(l.status)) throw conflict(`This listing is ${l.status}.`);
      if (quantity > l.quantity_available) throw badRequest("That's more than you have left.");
      await db.query("UPDATE listings SET quantity_available = quantity_available - $2, updated_at = now() WHERE id = $1", [id, quantity]);
      // A paused or expired listing with nothing left is simply sold out now.
      if (quantity === l.quantity_available && ["paused", "expired"].includes(l.status)) await db.query("UPDATE listings SET status = 'sold_out' WHERE id = $1", [id]);
      await syncListingStatus(db, id);
      await audit(db, { actorId: u.id, actorType: "user", action: "listing.sold_elsewhere", targetType: "listing", targetId: id, details: { quantity }, ip: req.ip, requestId: req.id });
      const after = await one(db, "SELECT status, quantity_available FROM listings WHERE id = $1", [id]);
      return { ok: true, status: after.status, quantityAvailable: after.quantity_available };
    });
  });

  // Views and shares, from the listing page. Anonymous visitors count too (once a day each).
  app.post("/api/listings/:id/track", async (req) => {
    const { id } = parse(idParam, req.params);
    const { kind } = parse(z.object({ kind: z.enum(["view", "share"]) }), req.body);
    await rateLimit([{ key: `track:ip:${req.ip}:1h`, max: 600, windowSec: 3600 }], "Too many requests. Try again later.");
    const visible = await tx(actorOf(req), (db) => one(db, "SELECT 1 FROM listings WHERE id = $1 AND status IN ('active', 'reserved', 'sold_out')", [id]));
    if (!visible) throw notFound();
    return { counted: await track(id, kind, req) };
  });
}
