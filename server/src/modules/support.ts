// Help requests: the buyer or the seller reports a problem with a deal (the other person joins the thread), or
// anyone asks support a question. Staff answer and resolve them in the admin panel. Walashy holds no money, so
// staff can't refund anyone; what they can do is warn, suspend, hide listings and reviews, and keep the record.

import type { FastifyInstance, FastifyRequest } from "fastify";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { emailProvider } from "../adapters/email/index.js";
import { storage } from "../adapters/storage/index.js";
import { config } from "../config.js";
import { log } from "../lib/logger.js";
import { audit } from "../lib/audit.js";
import { SYSTEM, many, one, tx, type Db } from "../lib/db.js";
import { badRequest, conflict, forbidden, notFound } from "../lib/errors.js";
import { NOTIFY, notify } from "../lib/i18n.js";
import { processPhoto } from "../lib/images.js";
import { rateLimit } from "../lib/ratelimit.js";
import { idParam, noStore, parse, requireStaff, requireUser, type SessionUser } from "../http.js";
import { readUpload } from "./listings.js";

export const ISSUE_REASONS = ["not_as_described", "locked", "not_genuine", "damaged", "not_received", "no_show", "other"] as const;
export const QUESTION_REASONS = ["safety", "account", "selling", "other"] as const;
/** How long after a deal completes either person can still report a problem with it (a locked phone shows up later). */
export const REPORT_AFTER_COMPLETION_DAYS = 7;
const MAX_PHOTOS = 6;

type Role = "customer" | "seller" | "staff";

/** Who the user is on this request, or a 404 when they have no business seeing it. "customer" opened it; "seller"
 *  is the other person in the deal (either side can open one), kept under that name for the stored author roles. */
async function access(db: Db, id: string, u: SessionUser): Promise<{ t: any; role: Role }> {
  const t = await one(db, "SELECT * FROM support_tickets WHERE id = $1", [id]);
  if (!t) throw notFound();
  if (t.user_id === u.id) return { t, role: "customer" };
  if (t.other_id === u.id) return { t, role: "seller" };
  if (u.staffRole && u.mfaVerified) return { t, role: "staff" };
  throw notFound();
}

async function ticketView(db: Db, t: any, role: Role) {
  const messages = await many(
    db,
    `SELECT m.id, m.author_role AS "authorRole", m.body, m.created_at AS "createdAt",
       CASE WHEN m.author_role = 'staff' THEN NULL ELSE u.display_name END AS "authorName"
     FROM support_messages m LEFT JOIN users u ON u.id = m.author_id WHERE m.ticket_id = $1 ORDER BY m.created_at`,
    [t.id],
  );
  const photos = await many(db, "SELECT id, uploaded_by, created_at FROM support_photos WHERE ticket_id = $1 ORDER BY created_at", [t.id]);
  const deal = t.conversation_id
    ? await one(
        db,
        `SELECT c.id, c.deal_status, c.quantity, c.agreed_price_cents, l.price_cents, l.currency, l.title, c.buyer_id
         FROM conversations c JOIN listings l ON l.id = c.listing_id WHERE c.id = $1`,
        [t.conversation_id],
      )
    : null;
  const people = await one(
    db,
    "SELECT (SELECT display_name FROM users WHERE id = $1) AS customer, (SELECT display_name FROM users WHERE id = $2) AS other",
    [t.user_id, t.other_id],
  );
  return {
    id: t.id,
    refNo: Number(t.ref_no),
    kind: t.kind,
    reason: t.reason,
    subject: t.subject,
    status: t.status,
    resolution: t.resolution,
    resolvedAt: t.resolved_at,
    createdAt: t.created_at,
    role,
    customerName: people?.customer ?? null,
    otherName: people?.other ?? null,
    deal: deal && {
      id: deal.id,
      status: deal.deal_status,
      title: deal.title,
      quantity: deal.quantity,
      // The price they agreed on, else the listed price (Walashy never handled the money either way).
      priceCents: deal.agreed_price_cents ?? deal.price_cents,
      currency: deal.currency,
      // Whether the person who opened the request was the buyer in the deal.
      openedBy: deal.buyer_id === t.user_id ? "buyer" : "seller",
    },
    messages,
    photos: photos.map((p) => ({ id: p.id, url: `/api/support/photos/${p.id}`, createdAt: p.created_at })),
  };
}

/** Everyone on the request except the author hears about a new message; staff see it in their queue. */
async function notifyOthers(db: Db, t: any, authorId: string | null, who: string) {
  const link = `/support/${t.id}`;
  for (const uid of [t.user_id, t.other_id].filter((x) => x && x !== authorId))
    await notify(db, uid, "support.reply", NOTIFY.supportReply, { ref: Number(t.ref_no), who }, link);
}

const createBody = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("deal_issue"),
    conversationId: z.uuid(),
    reason: z.enum(ISSUE_REASONS),
    body: z.string().trim().min(10, { error: "Describe the problem in a sentence or two." }).max(2000),
  }),
  z.object({
    kind: z.literal("question"),
    reason: z.enum(QUESTION_REASONS),
    subject: z.string().trim().min(3).max(120),
    body: z.string().trim().min(10, { error: "Describe the problem in a sentence or two." }).max(2000),
  }),
]);

export async function supportRoutes(app: FastifyInstance) {
  app.post("/api/support", async (req, reply) => {
    noStore(reply);
    const u = requireUser(req);
    const body = parse(createBody, req.body);
    await rateLimit([{ key: `support:${u.id}:1d`, max: 10, windowSec: 86_400 }], "Too many requests today. Reply in one you already opened.");
    return tx(SYSTEM, async (db) => {
      let otherId: string | null = null;
      let dealTitle = "";
      if (body.kind === "deal_issue") {
        const c = await one(
          db,
          `SELECT c.*, l.title FROM conversations c JOIN listings l ON l.id = c.listing_id
           WHERE c.id = $1 AND (c.buyer_id = $2 OR c.seller_id = $2) FOR UPDATE OF c`,
          [body.conversationId, u.id],
        );
        if (!c) throw notFound();
        if (!canReportDeal(c)) throw conflict("This deal can't have a problem reported now. Contact support instead.");
        const open = await one(db, "SELECT id FROM support_tickets WHERE conversation_id = $1 AND status = 'open'", [c.id]);
        if (open) throw conflict("There's already an open request for this deal.", { ticketId: open.id });
        otherId = c.buyer_id === u.id ? c.seller_id : c.buyer_id;
        dealTitle = c.title ?? "";
      }
      const t = await one(
        db,
        `INSERT INTO support_tickets (user_id, kind, conversation_id, other_id, reason, subject) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
        [u.id, body.kind, body.kind === "deal_issue" ? body.conversationId : null, otherId, body.reason, body.kind === "question" ? body.subject : dealTitle.slice(0, 120)],
      );
      await db.query("INSERT INTO support_messages (ticket_id, author_id, author_role, body) VALUES ($1, $2, 'customer', $3)", [t.id, u.id, body.body]);
      if (otherId) await notify(db, otherId, "support.issue", NOTIFY.issueOpened, { title: dealTitle, ref: Number(t.ref_no) }, `/support/${t.id}`);
      await audit(db, { actorId: u.id, actorType: "user", action: `support.${body.kind}.opened`, targetType: "support_ticket", targetId: t.id, ip: req.ip, requestId: req.id });
      return { id: t.id, refNo: Number(t.ref_no), reason: body.reason, kind: body.kind };
    }).then((r) => {
      // Tell the team; a mail failure never blocks the request itself.
      if (config.SUPPORT_NOTIFY_EMAIL) {
        const link = `${config.PUBLIC_URL.replace(/\/$/, "")}/admin/support?open=${r.id}`;
        emailProvider
          .send({
            to: config.SUPPORT_NOTIFY_EMAIL,
            subject: `Walashy help request #${r.refNo} (${r.kind === "deal_issue" ? "deal problem" : "question"}: ${r.reason})`,
            text: `New help request #${r.refNo}. Open it: ${link}`,
            html: `<p>New help request <b>#${r.refNo}</b> (${r.kind === "deal_issue" ? "deal problem" : "question"}: ${r.reason}).</p><p><a href="${link}">Open it in the admin panel</a></p>`,
          })
          .catch((err) => log.warn({ err: (err as Error).message }, "support notification e-mail failed"));
      }
      return { id: r.id, refNo: r.refNo };
    });
  });

  // Requests I opened, and problems the other person reported on a deal I'm in.
  app.get("/api/support", async (req, reply) => {
    noStore(reply);
    const u = requireUser(req);
    const rows = await tx(SYSTEM, (db) =>
      many(
        db,
        `SELECT t.id, t.ref_no, t.kind, t.reason, t.subject, t.status, t.conversation_id, t.created_at, t.last_message_at,
           CASE WHEN t.user_id = $1 THEN 'customer' ELSE 'seller' END AS role,
           (SELECT m.author_role FROM support_messages m WHERE m.ticket_id = t.id ORDER BY m.created_at DESC LIMIT 1) AS last_author
         FROM support_tickets t WHERE t.user_id = $1 OR t.other_id = $1 ORDER BY t.last_message_at DESC LIMIT 100`,
        [u.id],
      ),
    );
    return {
      tickets: rows.map((r) => ({
        id: r.id, refNo: Number(r.ref_no), kind: r.kind, reason: r.reason, subject: r.subject, status: r.status, conversationId: r.conversation_id,
        role: r.role, createdAt: r.created_at, lastMessageAt: r.last_message_at, lastAuthor: r.last_author,
      })),
    };
  });

  app.get("/api/support/:id", async (req, reply) => {
    noStore(reply);
    const u = requireUser(req);
    const { id } = parse(idParam, req.params);
    return tx(SYSTEM, async (db) => {
      const { t, role } = await access(db, id, u);
      return ticketView(db, t, role);
    });
  });

  app.post("/api/support/:id/messages", async (req, reply) => {
    noStore(reply);
    const u = requireUser(req);
    const { id } = parse(idParam, req.params);
    const { body } = parse(z.object({ body: z.string().trim().min(1).max(2000) }), req.body);
    await rateLimit([{ key: `support:msg:${u.id}:1h`, max: 60, windowSec: 3600 }]);
    return tx(SYSTEM, async (db) => {
      const { t, role } = await access(db, id, u);
      if (t.status !== "open" && role !== "staff") throw conflict("This request is closed. Open a new one if you still need help.");
      await db.query("INSERT INTO support_messages (ticket_id, author_id, author_role, body) VALUES ($1, $2, $3, $4)", [id, u.id, role, body]);
      await db.query("UPDATE support_tickets SET last_message_at = now() WHERE id = $1", [id]);
      await notifyOthers(db, t, u.id, role === "staff" ? "Walashy" : u.displayName);
      return ticketView(db, t, role);
    });
  });

  app.post("/api/support/:id/photos", async (req, reply) => {
    noStore(reply);
    const u = requireUser(req);
    const { id } = parse(idParam, req.params);
    await rateLimit([{ key: `upload:${u.id}:1h`, max: 120, windowSec: 3600 }], "Too many uploads. Try again in a while.");
    // Only people on the request get as far as decoding an image.
    await tx(SYSTEM, (db) => access(db, id, u));
    const img = await processPhoto(await readUpload(req));
    const key = `support/${id}/${randomUUID()}`;
    await storage.put(`${key}/full.webp`, img.full);
    try {
      return await tx(SYSTEM, async (db) => {
        const { t, role } = await access(db, id, u);
        if (role === "staff") throw forbidden("Staff can't add photos to a request.");
        if (t.status !== "open") throw conflict("This request is closed. Open a new one if you still need help.");
        const n = (await one(db, "SELECT count(*)::int AS n FROM support_photos WHERE ticket_id = $1", [id])).n;
        if (n >= MAX_PHOTOS) throw badRequest("A request can have up to 6 photos.");
        await db.query("INSERT INTO support_photos (ticket_id, uploaded_by, storage_key, width, height) VALUES ($1, $2, $3, $4, $5)", [id, u.id, key, img.width, img.height]);
        await db.query("UPDATE support_tickets SET last_message_at = now() WHERE id = $1", [id]);
        return ticketView(db, t, role);
      });
    } catch (err) {
      await storage.delete(key);
      throw err;
    }
  });

  // Photos are private to the people on the request and staff.
  app.get("/api/support/photos/:id", async (req, reply) => {
    const u = requireUser(req);
    const { id } = parse(idParam, req.params);
    const p = await tx(SYSTEM, async (db) => {
      const row = await one(db, "SELECT ticket_id, storage_key FROM support_photos WHERE id = $1", [id]);
      if (!row) throw notFound();
      await access(db, row.ticket_id, u);
      return row;
    });
    const buf = await storage.get(`${p.storage_key}/full.webp`);
    if (!buf) throw notFound();
    noStore(reply);
    reply.header("Content-Type", "image/webp");
    reply.header("X-Content-Type-Options", "nosniff");
    return reply.send(buf);
  });

  // The person who opened it can close it once they're sorted.
  app.post("/api/support/:id/close", async (req) => {
    const u = requireUser(req);
    const { id } = parse(idParam, req.params);
    return tx(SYSTEM, async (db) => {
      const { t, role } = await access(db, id, u);
      if (role !== "customer") throw forbidden("Only the person who opened the request can close it.");
      if (t.status !== "open") return { ok: true };
      await db.query("UPDATE support_tickets SET status = 'closed', resolution = 'Closed by the customer.', resolved_by = $2, resolved_at = now() WHERE id = $1", [id, u.id]);
      await db.query("INSERT INTO support_messages (ticket_id, author_role, body) VALUES ($1, 'system', 'Closed by the customer.')", [id]);
      return { ok: true };
    });
  });

  // ---- Staff --------------------------------------------------------------
  app.get("/api/admin/support", async (req, reply) => {
    noStore(reply);
    requireStaff(req);
    const { status } = parse(z.object({ status: z.enum(["open", "resolved", "closed"]).default("open") }), req.query);
    const rows = await tx(SYSTEM, (db) =>
      many(
        db,
        `SELECT t.id, t.ref_no, t.kind, t.reason, t.subject, t.status, t.conversation_id, t.created_at, t.last_message_at, t.resolution,
           c.display_name AS customer_name, s.display_name AS other_name,
           (SELECT m.author_role FROM support_messages m WHERE m.ticket_id = t.id ORDER BY m.created_at DESC LIMIT 1) AS last_author,
           (SELECT count(*)::int FROM support_photos p WHERE p.ticket_id = t.id) AS photos
         FROM support_tickets t JOIN users c ON c.id = t.user_id LEFT JOIN users s ON s.id = t.other_id
         WHERE t.status = $1 ORDER BY CASE WHEN t.kind = 'deal_issue' THEN 0 ELSE 1 END, t.created_at LIMIT 500`,
        [status],
      ),
    );
    return { tickets: rows.map((r) => ({ ...r, ref_no: Number(r.ref_no) })) };
  });

  app.post("/api/admin/support/:id/resolve", async (req) => {
    const staff = requireStaff(req, ["support", "moderator", "finance", "admin"]);
    const { id } = parse(idParam, req.params);
    const body = parse(z.object({ status: z.enum(["resolved", "closed"]), resolution: z.string().trim().min(3).max(1000) }), req.body);
    await tx(SYSTEM, async (db) => {
      const t = await one(db, "UPDATE support_tickets SET status = $2, resolution = $3, resolved_by = $4, resolved_at = now() WHERE id = $1 AND status = 'open' RETURNING *", [
        id, body.status, body.resolution, staff.id,
      ]);
      if (!t) throw conflict("This request is already resolved.");
      await db.query("INSERT INTO support_messages (ticket_id, author_id, author_role, body) VALUES ($1, $2, 'staff', $3)", [id, staff.id, body.resolution]);
      for (const uid of [t.user_id, t.other_id].filter(Boolean))
        await notify(db, uid, "support.resolved", NOTIFY.supportResolved, { ref: Number(t.ref_no), note: body.resolution }, `/support/${id}`);
      await audit(db, staffEntry(req, "admin.support.resolved", id, body));
    });
    return { ok: true };
  });
}

function staffEntry(req: FastifyRequest, action: string, id: string, details: Record<string, unknown>) {
  return { actorId: req.user!.id, actorType: "staff" as const, action, targetType: "support_ticket", targetId: id, details: { ...details, role: req.user!.staffRole }, ip: req.ip, requestId: req.id };
}

/**
 * Either person can report a problem while a deal is going on, or for a few days after it ended: a locked phone shows
 * up after the handover, and a seller who never turned up is reported after the buyer cancelled.
 */
export function canReportDeal(c: { deal_status: string; completed_at: Date | string | null; cancelled_at: Date | string | null }) {
  if (["open", "agreed", "reserved"].includes(c.deal_status)) return true;
  const ended = c.deal_status === "completed" ? c.completed_at : c.deal_status === "cancelled" ? c.cancelled_at : null;
  return !!ended && new Date(ended).getTime() > Date.now() - REPORT_AFTER_COMPLETION_DAYS * 86_400_000;
}
