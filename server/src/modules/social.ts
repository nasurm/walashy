import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { publicMediaUrl } from "../adapters/storage/index.js";
import { many, one, tx } from "../lib/db.js";
import { NOTIFY, notify } from "../lib/i18n.js";
import { badRequest, notFound } from "../lib/errors.js";
import { rateLimit } from "../lib/ratelimit.js";
import { maskContactInfo } from "../lib/redact.js";
import { actorOf, idParam, noStore, parse, requireUser } from "../http.js";

export async function socialRoutes(app: FastifyInstance) {
  // --- Favourites ---
  app.get("/api/favorites", async (req, reply) => {
    noStore(reply);
    const u = requireUser(req);
    const rows = await tx(actorOf(req), (db) =>
      many(
        db,
        `SELECT l.id, l.title, l.price_cents, l.currency, l.status, l.quantity_available, l.condition,
           (SELECT m.id FROM media m WHERE m.listing_id = l.id AND m.kind = 'photo' AND m.is_public ORDER BY m.position LIMIT 1) AS cover_id
         FROM favorites f JOIN listings l ON l.id = f.listing_id
         WHERE f.user_id = $1 ORDER BY f.created_at DESC`,
        [u.id],
      ),
    );
    return {
      favorites: rows.map((r) => ({
        id: r.id,
        title: r.title,
        priceCents: r.price_cents,
        currency: r.currency,
        available: r.status === "active" && r.quantity_available > 0,
        condition: r.condition,
        coverUrl: r.cover_id ? publicMediaUrl(r.cover_id, "thumb") : null,
      })),
    };
  });

  app.put("/api/favorites/:id", async (req) => {
    const u = requireUser(req);
    const { id } = parse(idParam, req.params);
    await tx(actorOf(req), async (db) => {
      const l = await one(db, "SELECT id FROM listings WHERE id = $1 AND status IN ('active', 'sold_out')", [id]);
      if (!l) throw notFound();
      await db.query("INSERT INTO favorites (user_id, listing_id) VALUES ($1, $2) ON CONFLICT DO NOTHING", [u.id, id]);
    });
    return { favorite: true };
  });

  app.delete("/api/favorites/:id", async (req) => {
    const u = requireUser(req);
    const { id } = parse(idParam, req.params);
    await tx(actorOf(req), (db) => db.query("DELETE FROM favorites WHERE user_id = $1 AND listing_id = $2", [u.id, id]));
    return { favorite: false };
  });

  // --- Chat ---
  app.post("/api/conversations", async (req) => {
    const u = requireUser(req);
    const { listingId } = parse(z.object({ listingId: z.uuid() }), req.body);
    return tx(actorOf(req), async (db) => {
      const l = await one(db, "SELECT id, seller_id FROM listings WHERE id = $1 AND status IN ('active', 'sold_out')", [listingId]);
      if (!l) throw notFound("This listing isn't available.");
      if (l.seller_id === u.id) throw badRequest("This is your own listing.");
      await db.query(
        "INSERT INTO conversations (listing_id, buyer_id, seller_id) VALUES ($1, $2, $3) ON CONFLICT (listing_id, buyer_id) DO NOTHING",
        [listingId, u.id, l.seller_id],
      );
      const c = await one(db, "SELECT id FROM conversations WHERE listing_id = $1 AND buyer_id = $2", [listingId, u.id]);
      return { id: c.id };
    });
  });

  app.get("/api/conversations", async (req, reply) => {
    noStore(reply);
    const u = requireUser(req);
    const rows = await tx(actorOf(req), (db) =>
      many(
        db,
        `SELECT c.id, c.listing_id, c.buyer_id, c.seller_id, c.last_message_at, l.title, l.price_cents, l.currency,
           (SELECT m.id FROM media m WHERE m.listing_id = l.id AND m.kind = 'photo' AND m.is_public ORDER BY m.position LIMIT 1) AS cover_id,
           other.display_name AS other_name,
           (SELECT body FROM messages WHERE conversation_id = c.id AND hidden_at IS NULL ORDER BY created_at DESC LIMIT 1) AS last_body,
           (SELECT count(*)::int FROM messages m WHERE m.conversation_id = c.id AND m.sender_id <> $1
              AND m.created_at > coalesce((SELECT last_read_at FROM conversation_reads r WHERE r.conversation_id = c.id AND r.user_id = $1), 'epoch')) AS unread
         FROM conversations c JOIN listings l ON l.id = c.listing_id
         JOIN public_profiles other ON other.id = CASE WHEN c.buyer_id = $1 THEN c.seller_id ELSE c.buyer_id END
         WHERE c.buyer_id = $1 OR c.seller_id = $1 ORDER BY c.last_message_at DESC LIMIT 100`,
        [u.id],
      ),
    );
    return {
      conversations: rows.map((r) => ({
        id: r.id,
        listingId: r.listing_id,
        listingTitle: r.title,
        priceCents: r.price_cents,
        currency: r.currency,
        coverUrl: r.cover_id ? publicMediaUrl(r.cover_id, "thumb") : null,
        role: r.buyer_id === u.id ? "buyer" : "seller",
        otherName: r.other_name,
        lastMessage: r.last_body,
        lastMessageAt: r.last_message_at,
        unread: r.unread,
      })),
    };
  });

  app.get("/api/conversations/:id/messages", async (req, reply) => {
    noStore(reply);
    const u = requireUser(req);
    const { id } = parse(idParam, req.params);
    const { after } = parse(z.object({ after: z.iso.datetime({ offset: true }).optional() }), req.query);
    return tx(actorOf(req), async (db) => {
      // RLS also restricts this to participants; the explicit check gives a clean 404.
      const c = await one(
        db,
        `SELECT c.*, l.title, l.price_cents, l.currency, l.status AS listing_status, other.display_name AS other_name
         FROM conversations c JOIN listings l ON l.id = c.listing_id
         JOIN public_profiles other ON other.id = CASE WHEN c.buyer_id = $2 THEN c.seller_id ELSE c.buyer_id END
         WHERE c.id = $1 AND (c.buyer_id = $2 OR c.seller_id = $2)`,
        [id, u.id],
      );
      if (!c) throw notFound();
      const msgs = await many(
        db,
        `SELECT id, sender_id, CASE WHEN hidden_at IS NULL THEN body ELSE '[removed by a moderator]' END AS body, masked, created_at
         FROM messages WHERE conversation_id = $1 AND ($2::timestamptz IS NULL OR created_at > $2) ORDER BY created_at LIMIT 200`,
        [id, after ?? null],
      );
      await db.query(
        `INSERT INTO conversation_reads (conversation_id, user_id) VALUES ($1, $2)
         ON CONFLICT (conversation_id, user_id) DO UPDATE SET last_read_at = now()`,
        [id, u.id],
      );
      return {
        conversation: {
          id: c.id,
          listingId: c.listing_id,
          listingTitle: c.title,
          priceCents: c.price_cents,
          currency: c.currency,
          listingStatus: c.listing_status,
          role: c.buyer_id === u.id ? "buyer" : "seller",
          otherName: c.other_name,
        },
        messages: msgs.map((m) => ({ id: m.id, mine: m.sender_id === u.id, body: m.body, masked: m.masked, createdAt: m.created_at })),
      };
    });
  });

  app.post("/api/conversations/:id/messages", async (req) => {
    const u = requireUser(req);
    const { id } = parse(idParam, req.params);
    const { body } = parse(z.object({ body: z.string().trim().min(1).max(2000) }), req.body);
    await rateLimit(
      [
        { key: `chat:${u.id}:1m`, max: 20, windowSec: 60 },
        { key: `chat:${u.id}:1d`, max: 500, windowSec: 86_400 },
      ],
      "You're sending messages too quickly. Wait a moment.",
    );
    const { text, masked } = maskContactInfo(body);
    return tx(actorOf(req), async (db) => {
      const c = await one(db, "SELECT * FROM conversations WHERE id = $1 AND (buyer_id = $2 OR seller_id = $2)", [id, u.id]);
      if (!c) throw notFound();
      const m = await one(
        db,
        "INSERT INTO messages (conversation_id, sender_id, body, masked) VALUES ($1, $2, $3, $4) RETURNING id, created_at",
        [id, u.id, text, masked],
      );
      await db.query("UPDATE conversations SET last_message_at = now() WHERE id = $1", [id]);
      const other = c.buyer_id === u.id ? c.seller_id : c.buyer_id;
      await notify(db, other, "chat.message", { title: NOTIFY.chat.title, body: { en: "{text}", ar: "{text}" } }, { name: u.displayName, text: text.slice(0, 120) }, `/inbox/${id}`);
      return { id: m.id, body: text, masked, createdAt: m.created_at };
    });
  });

  // --- Notifications ---
  app.get("/api/notifications", async (req, reply) => {
    noStore(reply);
    const u = requireUser(req);
    const rows = await tx(actorOf(req), (db) =>
      many(db, "SELECT id, type, title, body, link, read_at, created_at FROM notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50", [u.id]),
    );
    return { notifications: rows.map((n) => ({ id: n.id, type: n.type, title: n.title, body: n.body, link: n.link, read: !!n.read_at, createdAt: n.created_at })) };
  });

  app.post("/api/notifications/read", async (req) => {
    const u = requireUser(req);
    await tx(actorOf(req), (db) => db.query("UPDATE notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL", [u.id]));
    return { ok: true };
  });

  // --- Reports ---
  app.post("/api/reports", async (req) => {
    const u = requireUser(req);
    const body = parse(
      z.object({
        targetType: z.enum(["listing", "user", "message"]),
        targetId: z.uuid(),
        reason: z.enum(["scam", "stolen", "counterfeit", "wrong_info", "abuse", "spam", "other"]),
        details: z.string().trim().max(1000).default(""),
      }),
      req.body,
    );
    await rateLimit([{ key: `report:${u.id}:1h`, max: 10, windowSec: 3600 }]);
    await tx(actorOf(req), async (db) => {
      // The reporter must be able to see what they report (RLS enforces visibility).
      const visible =
        body.targetType === "listing"
          ? await one(db, "SELECT 1 FROM listings WHERE id = $1", [body.targetId])
          : body.targetType === "message"
            ? await one(db, "SELECT 1 FROM messages WHERE id = $1", [body.targetId])
            : await one(db, "SELECT 1 FROM public_profiles WHERE id = $1", [body.targetId]);
      if (!visible) throw notFound();
      await db.query("INSERT INTO reports (reporter_id, target_type, target_id, reason, details) VALUES ($1, $2, $3, $4, $5)", [
        u.id,
        body.targetType,
        body.targetId,
        body.reason,
        maskContactInfo(body.details).text,
      ]);
    });
    return { ok: true };
  });
}
