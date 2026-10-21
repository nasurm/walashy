import type { FastifyInstance } from "fastify";
import { randomInt } from "node:crypto";
import { z } from "zod";
import { publicMediaUrl } from "../adapters/storage/index.js";
import { config } from "../config.js";
import { audit } from "../lib/audit.js";
import { invalidateCatalog } from "../lib/cache.js";
import { decrypt } from "../lib/crypto.js";
import { SYSTEM, many, one, tx, type Db } from "../lib/db.js";
import { badRequest, conflict, forbidden, notFound } from "../lib/errors.js";
import { NOTIFY, formatMoney, moneyVar, notify } from "../lib/i18n.js";
import { rateLimit } from "../lib/ratelimit.js";
import { maskContactInfo } from "../lib/redact.js";
import { track } from "../lib/track.js";
import { trustOf } from "../lib/trust.js";
import { actorOf, idParam, localeOf, noStore, parse, requireUser, type SessionUser } from "../http.js";
import { publicSpecs } from "./listing-rules.js";
import { canReportDeal } from "./support.js";

// Deals. Every conversation between a buyer and a seller about a listing is a deal that moves
//   open → agreed (a price both accepted) → reserved (the seller holds it) → completed
// or ends cancelled. Completed needs both people to confirm the handover; Walashy never touches the money,
// it keeps the record: what was agreed, where they met, the buyer's checks, a bill of sale, and reviews.
//
// Inventory: a reservation takes the deal's units off the market (units_held); a cancellation puts them
// back; the seller confirming the handover keeps them off for good. The listing's status follows its stock.

/** What a buyer checks at the handover. Shown as a checklist in the deal and printed on the bill of sale. */
export const CHECKLIST = ["imei_match", "accounts_removed", "screen_touch", "cameras", "battery", "charging", "biometrics", "sim_calls"] as const;

const OPEN_STATES = ["open", "agreed", "reserved"];
const RECEIPT_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O or 1/I

type Role = "buyer" | "seller";
type DealRow = Record<string, any>;

/** A buyer has at most one open deal per listing; after it completes or is cancelled they can start another. */
const OPEN_DEAL_CONFLICT = "ON CONFLICT (listing_id, buyer_id) WHERE deal_status IN ('open', 'agreed', 'reserved') DO NOTHING";
const openDealFor = (db: Db, listingId: string, buyerId: string) =>
  one(db, "SELECT * FROM conversations WHERE listing_id = $1 AND buyer_id = $2 AND deal_status IN ('open', 'agreed', 'reserved')", [listingId, buyerId]);

/** Proposals still waiting for an answer are closed when the deal moves past negotiating. */
export const closeOpenProposals = (db: Db, id: string) =>
  db.query("UPDATE messages SET meta = jsonb_set(meta, '{status}', '\"replaced\"') WHERE conversation_id = $1 AND kind = 'proposal' AND meta->>'status' = 'open'", [id]);

const otherParty = (c: DealRow, userId: string) => (c.buyer_id === userId ? c.seller_id : c.buyer_id);
const roleOf = (c: DealRow, userId: string): Role => (c.buyer_id === userId ? "buyer" : "seller");

/** The deal with its listing, locked for an update. 404 for anyone but the two people in it. */
async function loadDeal(db: Db, id: string, userId: string) {
  const c = await one(
    db,
    `SELECT c.*, l.title, l.status AS listing_status, l.price_cents, l.currency, l.quantity_available, l.seller_id AS listing_seller
     FROM conversations c JOIN listings l ON l.id = c.listing_id
     WHERE c.id = $1 AND (c.buyer_id = $2 OR c.seller_id = $2) FOR UPDATE OF c`,
    [id, userId],
  );
  if (!c) throw notFound();
  return c;
}

/** Posts a message of any kind and keeps the conversation's bookkeeping (last activity, seller's first reply). */
async function post(db: Db, c: DealRow, sender: SessionUser, kind: "text" | "proposal" | "contact" | "event", body: string, meta: Record<string, unknown> = {}, masked = false) {
  const m = await one(
    db,
    "INSERT INTO messages (conversation_id, sender_id, body, masked, kind, meta) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, created_at",
    [c.id, sender.id, body, masked, kind, meta],
  );
  await db.query(
    `UPDATE conversations SET last_message_at = now(), updated_at = now(),
       seller_replied_at = CASE WHEN seller_replied_at IS NULL AND seller_id = $2 THEN now() ELSE seller_replied_at END
     WHERE id = $1`,
    [c.id, sender.id],
  );
  return m!;
}

/** The listing's status follows its stock (see app_listing_sync in migration 017). */
export async function syncListingStatus(db: Db, listingId: string) {
  await db.query("SELECT app_listing_sync($1)", [listingId]);
  invalidateCatalog();
}

/** Takes the deal's units off the market (for a reservation, or a handover without one). */
async function holdUnits(db: Db, c: DealRow) {
  const r = await one(db, "SELECT app_deal_hold($1) AS ok", [c.id]);
  if (!r.ok) throw conflict("There aren't enough left for this deal. Ask the buyer to take fewer, or update your stock.");
  c.units_held = c.quantity;
}

async function releaseUnits(db: Db, c: DealRow) {
  await db.query("SELECT app_deal_release($1)", [c.id]);
  c.units_held = 0;
}

const receiptCode = () => Array.from({ length: 10 }, () => RECEIPT_ALPHABET[randomInt(0, RECEIPT_ALPHABET.length)]).join("");

/** What each person may do next. The server enforces the same rules on every action. */
function actionsFor(c: DealRow, role: Role, reviewed: boolean) {
  const live = OPEN_STATES.includes(c.deal_status);
  const listingLive = ["active", "reserved"].includes(c.listing_status);
  const mineConfirmed = role === "seller" ? !!c.seller_confirmed_at : !!c.buyer_confirmed_at;
  // Once either side says the handover happened, the price and quantity are settled (and units may be held).
  const handedOver = !!c.seller_confirmed_at || !!c.buyer_confirmed_at;
  return {
    propose: live && c.deal_status !== "reserved" && listingLive && !handedOver,
    reserve: role === "seller" && (c.deal_status === "open" || c.deal_status === "agreed") && c.listing_status === "active" && !handedOver,
    meetup: live,
    confirm: live && !mineConfirmed,
    cancel: live && (role === "seller" || !c.seller_confirmed_at),
    checklist: live && role === "buyer",
    review: c.deal_status === "completed" && !reviewed,
  };
}

function dealView(c: DealRow, role: Role, reviewed: boolean) {
  return {
    status: c.deal_status,
    source: c.source,
    quantity: c.quantity,
    agreedPriceCents: c.agreed_price_cents,
    totalCents: (c.agreed_price_cents ?? c.price_cents) * c.quantity,
    meetup: c.meetup_place || c.meetup_at ? { place: c.meetup_place, at: c.meetup_at } : null,
    agreedAt: c.agreed_at,
    reservedAt: c.reserved_at,
    sellerConfirmedAt: c.seller_confirmed_at,
    buyerConfirmedAt: c.buyer_confirmed_at,
    completedAt: c.completed_at,
    cancelledAt: c.cancelled_at,
    cancelledByMe: c.cancelled_by ? c.cancelled_by === (role === "buyer" ? c.buyer_id : c.seller_id) : null,
    cancelReason: c.cancel_reason,
    checklist: CHECKLIST.map((key) => ({ key, done: !!c.checklist?.[key] })),
    receiptCode: c.deal_status === "completed" ? c.receipt_code : null,
    reviewed,
    actions: actionsFor(c, role, reviewed),
  };
}

const fullMessage = (m: DealRow, userId: string) => ({
  id: m.id,
  mine: m.sender_id === userId,
  kind: m.kind,
  body: m.hidden_at ? "[removed by a moderator]" : m.body,
  meta: m.hidden_at ? {} : m.meta,
  masked: m.masked,
  createdAt: m.created_at,
});

export async function dealRoutes(app: FastifyInstance) {
  // --- Start a deal (any first contact: a chat, or a revealed WhatsApp number / phone number) ---
  app.post("/api/conversations", async (req) => {
    const u = requireUser(req);
    const body = parse(z.object({ listingId: z.uuid(), message: z.string().trim().min(1).max(2000).optional() }), req.body);
    const { id, created } = await tx(actorOf(req), async (db) => {
      const l = await one(db, "SELECT id, seller_id FROM listings WHERE id = $1 AND status IN ('active', 'reserved', 'sold_out')", [body.listingId]);
      if (!l) throw notFound("This listing isn't available.");
      if (l.seller_id === u.id) throw badRequest("This is your own listing.");
      const ins = await one(
        db,
        `INSERT INTO conversations (listing_id, buyer_id, seller_id) VALUES ($1, $2, $3) ${OPEN_DEAL_CONFLICT} RETURNING id`,
        [body.listingId, u.id, l.seller_id],
      );
      const c = await openDealFor(db, body.listingId, u.id);
      return { id: c.id as string, created: !!ins };
    });
    if (created) await track(body.listingId, "chat", req);
    if (body.message) await sendText(req.user!, id, body.message);
    return { id };
  });

  // --- Direct contact: the seller's WhatsApp or phone number, one reveal at a time ---
  app.post("/api/listings/:id/contact", async (req, reply) => {
    noStore(reply);
    const u = requireUser(req);
    const { id } = parse(idParam, req.params);
    const { method } = parse(z.object({ method: z.enum(["whatsapp", "call"]) }), req.body);
    await rateLimit(
      [
        { key: `reveal:${u.id}:1d`, max: config.CONTACT_REVEALS_PER_DAY, windowSec: 86_400 },
        { key: `reveal:ip:${req.ip}:1d`, max: config.CONTACT_REVEALS_PER_DAY * 3, windowSec: 86_400 },
      ],
      "You've contacted many sellers today. Use chat, or try again tomorrow.",
    );
    // The seller's number can only be read by the system role, after these checks.
    const r = await tx(SYSTEM, async (db) => {
      const l = await one(
        db,
        `SELECT l.id, l.title, l.price_cents, l.currency, l.seller_id, u.contact_whatsapp, u.contact_calls, u.phone_enc, u.contact_phone_enc
         FROM listings l JOIN users u ON u.id = l.seller_id WHERE l.id = $1 AND l.status IN ('active', 'reserved') AND u.status = 'active'`,
        [id],
      );
      if (!l) throw notFound("This listing isn't available.");
      if (l.seller_id === u.id) throw badRequest("This is your own listing.");
      const allowed = method === "whatsapp" ? l.contact_whatsapp : l.contact_calls;
      const enc = l.phone_enc ?? l.contact_phone_enc;
      if (!allowed || !enc) throw forbidden(method === "whatsapp" ? "This seller prefers chat over WhatsApp." : "This seller prefers chat over calls.");
      return { listing: l, phone: decrypt(enc) as string, verified: !!l.phone_enc };
    });
    // The contact opens a deal, so the journey is tracked even when the talking happens on WhatsApp.
    const dealId = await tx(actorOf(req), async (db) => {
      await db.query(
        `INSERT INTO conversations (listing_id, buyer_id, seller_id, source) VALUES ($1, $2, $3, $4) ${OPEN_DEAL_CONFLICT}`,
        [id, u.id, r.listing.seller_id, method],
      );
      const c = await openDealFor(db, id, u.id);
      const already = await one(db, "SELECT 1 FROM messages WHERE conversation_id = $1 AND kind = 'event' AND body = 'contact_opened' AND meta->>'method' = $2", [c.id, method]);
      if (!already) {
        await post(db, c, u, "event", "contact_opened", { method });
        await notify(db, r.listing.seller_id, "deal.lead", method === "whatsapp" ? NOTIFY.leadWhatsapp : NOTIFY.leadCall, { name: u.displayName, title: r.listing.title }, `/inbox/${c.id}`);
      }
      await audit(db, { actorId: u.id, actorType: "user", action: `contact.${method}_revealed`, targetType: "listing", targetId: id, ip: req.ip, requestId: req.id });
      return c.id as string;
    });
    await track(id, method, req);
    const locale = localeOf(req);
    const url = `${config.PUBLIC_URL.replace(/\/$/, "")}/l/${id}`;
    const price = formatMoney(r.listing.price_cents, r.listing.currency, locale, "text");
    const text =
      locale === "ar"
        ? `السلام عليكم، شفت إعلانك على Walashy: ${r.listing.title} بسعر ${price}. هل ما زال متوفر؟ ${url}`
        : `Hi, I saw your ${r.listing.title} on Walashy for ${price}. Is it still available? ${url}`;
    const digits = r.phone.replace(/\D/g, "");
    return {
      method,
      phone: r.phone,
      numberVerified: r.verified,
      whatsappUrl: method === "whatsapp" ? `https://wa.me/${digits}?text=${encodeURIComponent(text)}` : null,
      telUrl: method === "call" ? `tel:${r.phone}` : null,
      dealId,
    };
  });

  // --- Inbox: every deal, buying and selling ---
  app.get("/api/conversations", async (req, reply) => {
    noStore(reply);
    const u = requireUser(req);
    const q = parse(z.object({ role: z.enum(["all", "buying", "selling"]).default("all"), state: z.enum(["all", "active", "done"]).default("all") }), req.query);
    const rows = await tx(actorOf(req), (db) =>
      many(
        db,
        `SELECT c.id, c.listing_id, c.buyer_id, c.seller_id, c.last_message_at, c.deal_status, c.quantity, c.agreed_price_cents,
           c.seller_confirmed_at, c.buyer_confirmed_at, c.source, l.title, l.price_cents, l.currency, l.status AS listing_status,
           (SELECT m.id FROM media m WHERE m.listing_id = l.id AND m.kind = 'photo' AND m.is_public ORDER BY m.position LIMIT 1) AS cover_id,
           coalesce(other.display_name, '—') AS other_name,
           last.body AS last_body, last.kind AS last_kind, last.meta AS last_meta, last.sender_id AS last_sender,
           (SELECT count(*)::int FROM messages m WHERE m.conversation_id = c.id AND m.sender_id <> $1
              AND m.created_at > coalesce((SELECT last_read_at FROM conversation_reads r WHERE r.conversation_id = c.id AND r.user_id = $1), 'epoch')) AS unread,
           c.deal_status IN ('open', 'agreed') AND EXISTS (SELECT 1 FROM messages p WHERE p.conversation_id = c.id AND p.kind = 'proposal' AND p.meta->>'status' = 'open' AND p.sender_id <> $1) AS proposal_waiting
         FROM conversations c JOIN listings l ON l.id = c.listing_id
         LEFT JOIN public_profiles other ON other.id = CASE WHEN c.buyer_id = $1 THEN c.seller_id ELSE c.buyer_id END
         LEFT JOIN LATERAL (SELECT body, kind, meta, sender_id FROM messages WHERE conversation_id = c.id AND hidden_at IS NULL ORDER BY created_at DESC LIMIT 1) last ON true
         WHERE (c.buyer_id = $1 OR c.seller_id = $1)
           AND ($2 = 'all' OR ($2 = 'buying' AND c.buyer_id = $1) OR ($2 = 'selling' AND c.seller_id = $1))
           AND ($3 = 'all' OR ($3 = 'active' AND c.deal_status IN ('open', 'agreed', 'reserved')) OR ($3 = 'done' AND c.deal_status IN ('completed', 'cancelled')))
         ORDER BY c.last_message_at DESC LIMIT 200`,
        [u.id, q.role, q.state],
      ),
    );
    return {
      conversations: rows.map((r) => {
        const role: Role = r.buyer_id === u.id ? "buyer" : "seller";
        // What this person needs to do, so the inbox can lead with it.
        const needs =
          r.proposal_waiting
            ? "answer_price"
            : OPEN_STATES.includes(r.deal_status) && role === "buyer" && r.seller_confirmed_at && !r.buyer_confirmed_at
              ? "confirm_received"
              : OPEN_STATES.includes(r.deal_status) && role === "seller" && r.buyer_confirmed_at && !r.seller_confirmed_at
                ? "confirm_handover"
                : role === "seller" && r.last_sender && r.last_sender !== u.id && OPEN_STATES.includes(r.deal_status)
                  ? "reply"
                  : null;
        return {
          id: r.id,
          listingId: r.listing_id,
          listingTitle: r.title,
          priceCents: r.price_cents,
          currency: r.currency,
          coverUrl: r.cover_id ? publicMediaUrl(r.cover_id, "thumb") : null,
          role,
          otherName: r.other_name,
          deal: { status: r.deal_status, quantity: r.quantity, agreedPriceCents: r.agreed_price_cents, source: r.source },
          lastMessage: r.last_body ? { kind: r.last_kind, body: r.last_body, meta: r.last_meta, mine: r.last_sender === u.id } : null,
          lastMessageAt: r.last_message_at,
          unread: r.unread,
          needs,
        };
      }),
    };
  });

  // --- One deal: the conversation, the deal state, the other person's track record ---
  app.get("/api/conversations/:id/messages", async (req, reply) => {
    noStore(reply);
    const u = requireUser(req);
    const { id } = parse(idParam, req.params);
    const { after } = parse(z.object({ after: z.iso.datetime({ offset: true }).optional() }), req.query);
    const data = await tx(actorOf(req), async (db) => {
      // RLS also restricts this to participants; the explicit check gives a clean 404.
      const c = await one(
        db,
        `SELECT c.*, l.title, l.price_cents, l.currency, l.status AS listing_status, l.condition, l.city, l.quantity_available, l.negotiable,
           (SELECT m.id FROM media m WHERE m.listing_id = l.id AND m.kind = 'photo' AND m.is_public ORDER BY m.position LIMIT 1) AS cover_id,
           coalesce(other.display_name, '—') AS other_name, CASE WHEN c.buyer_id = $2 THEN c.seller_id ELSE c.buyer_id END AS other_id
         FROM conversations c JOIN listings l ON l.id = c.listing_id
         LEFT JOIN public_profiles other ON other.id = CASE WHEN c.buyer_id = $2 THEN c.seller_id ELSE c.buyer_id END
         WHERE c.id = $1 AND (c.buyer_id = $2 OR c.seller_id = $2)`,
        [id, u.id],
      );
      if (!c) throw notFound();
      const msgs = await many(
        db,
        // The newest 300, oldest first.
        `SELECT * FROM (SELECT id, sender_id, body, masked, kind, meta, hidden_at, created_at
           FROM messages WHERE conversation_id = $1 AND ($2::timestamptz IS NULL OR created_at > $2) ORDER BY created_at DESC LIMIT 300) m
         ORDER BY created_at`,
        [id, after ?? null],
      );
      await db.query(
        `INSERT INTO conversation_reads (conversation_id, user_id) VALUES ($1, $2)
         ON CONFLICT (conversation_id, user_id) DO UPDATE SET last_read_at = now()`,
        [id, u.id],
      );
      const reviewed = !!(await one(db, "SELECT 1 FROM reviews WHERE conversation_id = $1 AND reviewer_id = $2", [id, u.id]));
      const issue = await one(db, "SELECT id, ref_no FROM support_tickets WHERE conversation_id = $1 AND status = 'open'", [id]);
      return { c, msgs, reviewed, issue };
    });
    const { c, msgs, reviewed, issue } = data;
    const role = roleOf(c, u.id);
    const trust = after ? null : (await tx(SYSTEM, (db) => trustOf(db, [c.other_id]))).get(c.other_id);
    return {
      conversation: {
        id: c.id,
        listingId: c.listing_id,
        listingTitle: c.title,
        priceCents: c.price_cents,
        currency: c.currency,
        condition: c.condition,
        city: c.city,
        negotiable: c.negotiable,
        quantityAvailable: c.quantity_available + c.units_held,
        listingStatus: c.listing_status,
        coverUrl: c.cover_id ? publicMediaUrl(c.cover_id, "thumb") : null,
        role,
        otherId: c.other_id,
        otherName: c.other_name,
        otherTrust: trust ?? undefined,
      },
      deal: {
        ...dealView(c, role, reviewed),
        // A problem with the other person goes to a help request both of them and staff can read.
        openIssue: issue ? { id: issue.id, refNo: Number(issue.ref_no) } : null,
        canReport: !issue && canReportDeal(c),
      },
      messages: msgs.map((m) => fullMessage(m, u.id)),
    };
  });

  app.post("/api/conversations/:id/messages", async (req) => {
    const u = requireUser(req);
    const { id } = parse(idParam, req.params);
    const { body } = parse(z.object({ body: z.string().trim().min(1).max(2000) }), req.body);
    return sendText(u, id, body);
  });

  // --- Price: either side proposes, the other accepts or declines. Nothing is charged. ---
  app.post("/api/conversations/:id/proposals", async (req) => {
    const u = requireUser(req);
    const { id } = parse(idParam, req.params);
    const body = parse(z.object({ priceCents: z.number().int().min(100).max(100_000_000), quantity: z.number().int().min(1).max(10_000).default(1) }), req.body);
    await rateLimit([{ key: `proposal:${u.id}:1h`, max: 40, windowSec: 3600 }], "You're sending prices too quickly. Wait a moment.");
    return tx(actorOf(req), async (db) => {
      const c = await loadDeal(db, id, u.id);
      const role = roleOf(c, u.id);
      if (!actionsFor(c, role, false).propose) throw conflict("Prices can't be changed at this stage of the deal.");
      if (body.quantity > c.quantity_available + c.units_held) throw badRequest("The seller doesn't have that many.");
      // One open price at a time: a new proposal replaces whatever was waiting.
      await closeOpenProposals(db, id);
      const m = await post(db, c, u, "proposal", "proposal", { priceCents: body.priceCents, quantity: body.quantity, status: "open", by: role });
      await notify(
        db,
        otherParty(c, u.id),
        "deal.proposal",
        NOTIFY.proposal,
        { name: u.displayName, amount: moneyVar(body.priceCents * body.quantity, c.currency), title: c.title },
        `/inbox/${id}`,
      );
      return { ok: true, messageId: m.id };
    });
  });

  app.post("/api/conversations/:id/proposals/:messageId", async (req) => {
    const u = requireUser(req);
    const { id, messageId } = parse(z.object({ id: z.uuid(), messageId: z.uuid() }), req.params);
    const { action } = parse(z.object({ action: z.enum(["accept", "decline", "withdraw"]) }), req.body);
    return tx(actorOf(req), async (db) => {
      const c = await loadDeal(db, id, u.id);
      const p = await one(db, "SELECT * FROM messages WHERE id = $1 AND conversation_id = $2 AND kind = 'proposal' FOR UPDATE", [messageId, id]);
      if (!p || p.meta.status !== "open") throw conflict("This price is no longer open.");
      const mine = p.sender_id === u.id;
      if (action === "withdraw" ? !mine : mine) throw forbidden(action === "withdraw" ? "Only the person who proposed a price can withdraw it." : "The other person answers your proposal.");
      const status = action === "accept" ? "accepted" : action === "decline" ? "declined" : "withdrawn";
      await db.query("UPDATE messages SET meta = jsonb_set(meta, '{status}', to_jsonb($2::text)) WHERE id = $1", [messageId, status]);
      const total = moneyVar(p.meta.priceCents * p.meta.quantity, c.currency);
      if (action === "accept") {
        if (!actionsFor(c, roleOf(c, u.id), false).propose) throw conflict("Prices can't be changed at this stage of the deal.");
        if (p.meta.quantity > c.quantity_available + c.units_held) throw conflict("There aren't enough left for this deal. Ask the buyer to take fewer, or update your stock.");
        await db.query(
          "UPDATE conversations SET deal_status = 'agreed', agreed_price_cents = $2, quantity = $3, agreed_at = now(), updated_at = now() WHERE id = $1",
          [id, p.meta.priceCents, p.meta.quantity],
        );
        await post(db, c, u, "event", "agreed", { priceCents: p.meta.priceCents, quantity: p.meta.quantity });
        await notify(db, p.sender_id, "deal.agreed", NOTIFY.agreed, { amount: total, title: c.title }, `/inbox/${id}`);
      } else if (action === "decline") {
        await notify(db, p.sender_id, "deal.declined", NOTIFY.declined, { name: u.displayName, amount: total, title: c.title }, `/inbox/${id}`);
      }
      return { ok: true, status };
    });
  });

  // --- Where and when to meet ---
  app.post("/api/conversations/:id/meetup", async (req) => {
    const u = requireUser(req);
    const { id } = parse(idParam, req.params);
    const body = parse(z.object({ place: z.string().trim().min(2).max(200), at: z.iso.datetime({ offset: true }).nullish() }), req.body);
    if (maskContactInfo(body.place).masked) throw badRequest("Leave phone numbers out of the meeting place. Share contact details from the deal instead.");
    if (body.at && new Date(body.at).getTime() < Date.now() - 3600_000) throw badRequest("Choose a time in the future.");
    return tx(actorOf(req), async (db) => {
      const c = await loadDeal(db, id, u.id);
      if (!actionsFor(c, roleOf(c, u.id), false).meetup) throw conflict("This deal is closed.");
      await db.query("UPDATE conversations SET meetup_place = $2, meetup_at = $3, updated_at = now() WHERE id = $1", [id, body.place, body.at ?? null]);
      await post(db, c, u, "event", "meetup", { place: body.place, at: body.at ?? null });
      await notify(
        db,
        otherParty(c, u.id),
        "deal.meetup",
        NOTIFY.meetup,
        { name: u.displayName, place: body.place, when: body.at ? new Date(body.at).toISOString().slice(0, 16).replace("T", " ") : "" },
        `/inbox/${id}`,
      );
      return { ok: true };
    });
  });

  // --- The seller holds it for this buyer ---
  app.post("/api/conversations/:id/reserve", async (req) => {
    const u = requireUser(req);
    const { id } = parse(idParam, req.params);
    return tx(actorOf(req), async (db) => {
      const c = await loadDeal(db, id, u.id);
      if (roleOf(c, u.id) !== "seller") throw forbidden("Only the seller can reserve it.");
      if (!actionsFor(c, "seller", false).reserve) throw conflict("This deal can't be reserved now.");
      await holdUnits(db, c);
      await db.query(
        `UPDATE conversations SET deal_status = 'reserved', reserved_at = now(), agreed_price_cents = coalesce(agreed_price_cents, $2),
           agreed_at = coalesce(agreed_at, now()), updated_at = now() WHERE id = $1`,
        [id, c.price_cents],
      );
      c.deal_status = "reserved";
      await closeOpenProposals(db, id);
      await syncListingStatus(db, c.listing_id);
      await post(db, c, u, "event", "reserved", { quantity: c.quantity });
      await notify(db, c.buyer_id, "deal.reserved", NOTIFY.reserved, { name: u.displayName, title: c.title }, `/inbox/${id}`);
      await audit(db, { actorId: u.id, actorType: "user", action: "deal.reserved", targetType: "conversation", targetId: id, ip: req.ip, requestId: req.id });
      return { ok: true };
    });
  });

  // --- Handover: each side confirms; both confirmations complete the deal ---
  app.post("/api/conversations/:id/confirm", async (req) => {
    const u = requireUser(req);
    const { id } = parse(idParam, req.params);
    parse(z.object({ confirm: z.literal(true, { error: "Confirm the handover to continue." }) }), req.body);
    return tx(actorOf(req), async (db) => {
      const c = await loadDeal(db, id, u.id);
      const role = roleOf(c, u.id);
      if (!actionsFor(c, role, false).confirm) throw conflict("You've already confirmed this deal, or it's closed.");
      if (role === "seller") {
        // The phone left the seller's hands: its units leave the market for good.
        await holdUnits(db, c);
        await db.query("UPDATE conversations SET seller_confirmed_at = now(), agreed_price_cents = coalesce(agreed_price_cents, $2), updated_at = now() WHERE id = $1", [id, c.price_cents]);
        c.seller_confirmed_at = new Date();
      } else {
        await db.query("UPDATE conversations SET buyer_confirmed_at = now(), updated_at = now() WHERE id = $1", [id]);
        c.buyer_confirmed_at = new Date();
      }
      const done = c.seller_confirmed_at && c.buyer_confirmed_at;
      if (done) {
        await db.query(
          `UPDATE conversations SET deal_status = 'completed', completed_at = now(), receipt_code = $2,
             agreed_price_cents = coalesce(agreed_price_cents, $3), updated_at = now() WHERE id = $1`,
          [id, receiptCode(), c.price_cents],
        );
        await closeOpenProposals(db, id);
        await post(db, c, u, "event", "completed", {});
        const names = await one(
          db,
          "SELECT (SELECT display_name FROM public_profiles WHERE id = $1) AS buyer, (SELECT display_name FROM public_profiles WHERE id = $2) AS seller",
          [c.buyer_id, c.seller_id],
        );
        await notify(db, c.buyer_id, "deal.completed", NOTIFY.completed, { title: c.title, name: names?.seller ?? "" }, `/inbox/${id}`);
        await notify(db, c.seller_id, "deal.completed", NOTIFY.completed, { title: c.title, name: names?.buyer ?? "" }, `/inbox/${id}`);
      } else {
        await post(db, c, u, "event", role === "seller" ? "seller_confirmed" : "buyer_confirmed", {});
        await notify(
          db,
          otherParty(c, u.id),
          role === "seller" ? "deal.seller_confirmed" : "deal.buyer_confirmed",
          role === "seller" ? NOTIFY.sellerConfirmed : NOTIFY.buyerConfirmed,
          { name: u.displayName, title: c.title },
          `/inbox/${id}`,
        );
      }
      await syncListingStatus(db, c.listing_id);
      await audit(db, { actorId: u.id, actorType: "user", action: `deal.${role}_confirmed`, targetType: "conversation", targetId: id, details: { completed: !!done }, ip: req.ip, requestId: req.id });
      return { ok: true, completed: !!done };
    });
  });

  app.post("/api/conversations/:id/cancel", async (req) => {
    const u = requireUser(req);
    const { id } = parse(idParam, req.params);
    const { reason } = parse(z.object({ reason: z.string().trim().max(300).default("") }), req.body);
    return tx(actorOf(req), async (db) => {
      const c = await loadDeal(db, id, u.id);
      const role = roleOf(c, u.id);
      if (!actionsFor(c, role, false).cancel)
        throw conflict(role === "buyer" && c.seller_confirmed_at ? "The seller confirmed the handover. If something is wrong, report it to us." : "This deal is already closed.");
      await releaseUnits(db, c);
      await db.query(
        `UPDATE conversations SET deal_status = 'cancelled', cancelled_at = now(), cancelled_by = $2, cancel_reason = $3,
           seller_confirmed_at = NULL, buyer_confirmed_at = NULL, updated_at = now() WHERE id = $1`,
        [id, u.id, maskContactInfo(reason).text || null],
      );
      await closeOpenProposals(db, id);
      await syncListingStatus(db, c.listing_id);
      await post(db, c, u, "event", "cancelled", { reason: maskContactInfo(reason).text });
      await notify(db, otherParty(c, u.id), "deal.cancelled", NOTIFY.cancelled, { name: u.displayName, title: c.title, reason: maskContactInfo(reason).text }, `/inbox/${id}`);
      await audit(db, { actorId: u.id, actorType: "user", action: "deal.cancelled", targetType: "conversation", targetId: id, details: { role, reason: maskContactInfo(reason).text }, ip: req.ip, requestId: req.id });
      return { ok: true };
    });
  });

  // --- The buyer's handover checks ---
  app.put("/api/conversations/:id/checklist", async (req) => {
    const u = requireUser(req);
    const { id } = parse(idParam, req.params);
    const { item, done } = parse(z.object({ item: z.enum(CHECKLIST), done: z.boolean() }), req.body);
    return tx(actorOf(req), async (db) => {
      const c = await loadDeal(db, id, u.id);
      if (!actionsFor(c, roleOf(c, u.id), false).checklist) throw forbidden("The buyer ticks the checks at the handover.");
      const r = await one(db, "UPDATE conversations SET checklist = checklist || jsonb_build_object($2::text, $3::boolean), updated_at = now() WHERE id = $1 RETURNING checklist", [id, item, done]);
      return { checklist: CHECKLIST.map((key) => ({ key, done: !!r.checklist[key] })) };
    });
  });

  // --- Share my own number in the deal (by choice, for WhatsApp or a call) ---
  app.post("/api/conversations/:id/share-contact", async (req) => {
    const u = requireUser(req);
    const { id } = parse(idParam, req.params);
    const { method } = parse(z.object({ method: z.enum(["whatsapp", "call"]) }), req.body);
    const phone = await tx(SYSTEM, async (db) => {
      const row = await one(db, "SELECT phone_enc, contact_phone_enc FROM users WHERE id = $1", [u.id]);
      const enc = row?.phone_enc ?? row?.contact_phone_enc;
      return enc ? { e164: decrypt(enc), verified: !!row.phone_enc } : null;
    });
    if (!phone) throw badRequest("Add a mobile number in your account first.");
    return tx(actorOf(req), async (db) => {
      const c = await loadDeal(db, id, u.id);
      if (!OPEN_STATES.includes(c.deal_status) && c.deal_status !== "completed") throw conflict("This deal is closed.");
      await post(db, c, u, "contact", "contact", { method, phone: phone.e164, verified: phone.verified });
      await notify(db, otherParty(c, u.id), "chat.message", { title: NOTIFY.chat.title }, { name: u.displayName }, `/inbox/${id}`);
      return { ok: true };
    });
  });

  // --- Reviews, both ways, after a completed deal ---
  app.post("/api/conversations/:id/review", async (req) => {
    const u = requireUser(req);
    const { id } = parse(idParam, req.params);
    const body = parse(z.object({ rating: z.number().int().min(1).max(5), body: z.string().trim().max(1000).default("") }), req.body);
    return tx(actorOf(req), async (db) => {
      const c = await loadDeal(db, id, u.id);
      if (c.deal_status !== "completed") throw conflict("You can review once both of you have confirmed the deal.");
      const role = roleOf(c, u.id);
      const ins = await one(
        db,
        `INSERT INTO reviews (conversation_id, listing_id, reviewer_id, reviewee_id, reviewer_role, rating, body)
         VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (conversation_id, reviewer_id) DO NOTHING RETURNING id`,
        [id, c.listing_id, u.id, otherParty(c, u.id), role, body.rating, maskContactInfo(body.body).text],
      );
      if (!ins) throw conflict("You've already reviewed this deal.");
      await notify(db, otherParty(c, u.id), "deal.reviewed", NOTIFY.reviewed, { name: u.displayName, rating: body.rating, title: c.title }, role === "buyer" ? `/s/${c.seller_id}` : `/inbox/${id}`);
      return { ok: true };
    });
  });

  // --- Bill of sale ---
  app.get("/api/conversations/:id/receipt", async (req, reply) => {
    noStore(reply);
    const u = requireUser(req);
    const { id } = parse(idParam, req.params);
    const r = await tx(actorOf(req), async (db) => {
      const c = await one(
        db,
        `SELECT c.*, l.title, l.specs, l.condition, l.currency, l.city, l.accessories,
           coalesce(s.display_name, 'Deleted user') AS seller_name, s.city AS seller_city, coalesce(b.display_name, 'Deleted user') AS buyer_name
         FROM conversations c JOIN listings l ON l.id = c.listing_id
         -- A bill of sale outlives either account: a deleted account shows as such (public_profiles lists active ones).
         LEFT JOIN public_profiles s ON s.id = c.seller_id LEFT JOIN public_profiles b ON b.id = c.buyer_id
         WHERE c.id = $1 AND (c.buyer_id = $2 OR c.seller_id = $2)`,
        [id, u.id],
      );
      if (!c) throw notFound();
      if (c.deal_status !== "completed") throw conflict("The bill of sale is ready once both of you confirm the handover.");
      return c;
    });
    return {
      code: r.receipt_code,
      verifyUrl: `${config.PUBLIC_URL.replace(/\/$/, "")}/r/${r.receipt_code}`,
      item: { title: r.title, specs: publicSpecs(r.specs), condition: r.condition, accessories: r.accessories },
      quantity: r.quantity,
      unitPriceCents: r.agreed_price_cents,
      totalCents: r.agreed_price_cents * r.quantity,
      currency: r.currency,
      seller: { name: r.seller_name, city: r.seller_city },
      buyer: { name: r.buyer_name },
      meetup: r.meetup_place ? { place: r.meetup_place, at: r.meetup_at } : null,
      checklist: CHECKLIST.map((key) => ({ key, done: !!r.checklist?.[key] })),
      sellerConfirmedAt: r.seller_confirmed_at,
      buyerConfirmedAt: r.buyer_confirmed_at,
      completedAt: r.completed_at,
      paidDirectly: true,
    };
  });

  // Anyone holding a bill of sale can check it's real. Shows the item and date, never the price or full names.
  app.get("/api/receipts/:code", async (req, reply) => {
    noStore(reply);
    const { code } = parse(z.object({ code: z.string().regex(/^[A-Za-z0-9]{10}$/) }), req.params);
    await rateLimit([{ key: `receipt:ip:${req.ip}:1h`, max: 60, windowSec: 3600 }], "Too many attempts. Try again later.");
    const r = await tx(SYSTEM, (db) =>
      one(
        db,
        `SELECT c.completed_at, c.quantity, l.title, l.condition, s.display_name AS seller_name, b.display_name AS buyer_name
         FROM conversations c JOIN listings l ON l.id = c.listing_id JOIN users s ON s.id = c.seller_id JOIN users b ON b.id = c.buyer_id
         WHERE c.receipt_code = $1 AND c.deal_status = 'completed'`,
        [code.toUpperCase()],
      ),
    );
    if (!r) return { valid: false };
    const initial = (n: string) => `${n.trim().split(/\s+/)[0]} ${n.trim().split(/\s+/)[1]?.[0] ?? ""}`.trim();
    return { valid: true, title: r.title, condition: r.condition, quantity: r.quantity, completedAt: r.completed_at, seller: initial(r.seller_name), buyer: initial(r.buyer_name) };
  });
}

async function sendText(u: SessionUser, id: string, raw: string) {
  await rateLimit(
    [
      { key: `chat:${u.id}:1m`, max: 20, windowSec: 60 },
      { key: `chat:${u.id}:1d`, max: 500, windowSec: 86_400 },
    ],
    "You're sending messages too quickly. Wait a moment.",
  );
  // Typed numbers stay hidden so nobody's contact details leak by accident; sharing one is a deliberate button.
  const { text, masked } = maskContactInfo(raw);
  return tx({ kind: "user", userId: u.id }, async (db) => {
    const c = await one(db, "SELECT * FROM conversations WHERE id = $1 AND (buyer_id = $2 OR seller_id = $2)", [id, u.id]);
    if (!c) throw notFound();
    const m = await post(db, c, u, "text", text, {}, masked);
    await notify(db, otherParty(c, u.id), "chat.message", { title: NOTIFY.chat.title, body: { en: "{text}", ar: "{text}" } }, { name: u.displayName, text: text.slice(0, 120) }, `/inbox/${id}`);
    return { id: m.id, kind: "text", body: text, masked, createdAt: m.created_at };
  });
}
