import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { publicMediaUrl } from "../adapters/storage/index.js";
import { many, one, tx } from "../lib/db.js";
import { badRequest, notFound } from "../lib/errors.js";
import { rateLimit } from "../lib/ratelimit.js";
import { maskContactInfo } from "../lib/redact.js";
import { track } from "../lib/track.js";
import { filtersFrom } from "./catalog.js";
import { actorOf, idParam, noStore, parse, requireUser } from "../http.js";

const MAX_SAVED = 20;

/** A saved search is the store's own URL parameters, so opening it shows exactly what the alert matches. */
const savedQuery = z
  .object({
    q: z.string().max(200).optional(),
    category: z.string().max(30).optional(),
    brand: z.string().max(400).optional(),
    series: z.string().max(400).optional(),
    model: z.string().max(400).optional(),
    storage: z.string().max(100).optional(),
    maxPrice: z.coerce.number().int().min(1).optional(),
    minPrice: z.coerce.number().int().min(0).optional(),
    minCondition: z.string().max(20).optional(),
    delivery: z.enum(["delivery", "pickup", "any"]).optional(),
    city: z.string().max(60).optional(),
  })
  .strict();

export async function socialRoutes(app: FastifyInstance) {
  // --- Favourites ---
  app.get("/api/favorites", async (req, reply) => {
    noStore(reply);
    const u = requireUser(req);
    const rows = await tx(actorOf(req), (db) =>
      many(
        db,
        `SELECT l.id, l.title, l.price_cents, l.currency, l.status, l.quantity_available, l.condition,
           CASE WHEN l.previous_price_cents > l.price_cents AND l.price_changed_at > f.created_at THEN l.previous_price_cents END AS was_cents,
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
        status: r.status,
        // Dropped since it was saved: the reason to look again.
        wasCents: r.was_cents,
        condition: r.condition,
        coverUrl: r.cover_id ? publicMediaUrl(r.cover_id, "thumb") : null,
      })),
    };
  });

  app.put("/api/favorites/:id", async (req) => {
    const u = requireUser(req);
    const { id } = parse(idParam, req.params);
    await tx(actorOf(req), async (db) => {
      const l = await one(db, "SELECT id FROM listings WHERE id = $1 AND status IN ('active', 'reserved', 'sold_out')", [id]);
      if (!l) throw notFound();
      await db.query("INSERT INTO favorites (user_id, listing_id) VALUES ($1, $2) ON CONFLICT DO NOTHING", [u.id, id]);
    });
    await track(id, "save", req);
    return { favorite: true };
  });

  app.delete("/api/favorites/:id", async (req) => {
    const u = requireUser(req);
    const { id } = parse(idParam, req.params);
    await tx(actorOf(req), (db) => db.query("DELETE FROM favorites WHERE user_id = $1 AND listing_id = $2", [u.id, id]));
    return { favorite: false };
  });

  // --- Saved searches: "tell me when an iPhone 13 under 1,500 is listed in Riyadh" ---
  app.get("/api/saved-searches", async (req, reply) => {
    noStore(reply);
    const u = requireUser(req);
    const rows = await tx(actorOf(req), (db) =>
      many(db, "SELECT id, label, query, alerts, last_alert_at, created_at FROM saved_searches WHERE user_id = $1 ORDER BY created_at DESC", [u.id]),
    );
    return { searches: rows.map((r) => ({ id: r.id, label: r.label, query: r.query, alerts: r.alerts, lastAlertAt: r.last_alert_at, createdAt: r.created_at })) };
  });

  app.post("/api/saved-searches", async (req) => {
    const u = requireUser(req);
    const body = parse(z.object({ label: z.string().trim().min(1).max(80), query: savedQuery }), req.body);
    if (!Object.values(body.query).some((v) => v !== undefined && v !== "")) throw badRequest("Search for something first, then save it.");
    await filtersFrom(body.query); // the same validation the store applies
    return tx(actorOf(req), async (db) => {
      const n = await one(db, "SELECT count(*)::int AS n FROM saved_searches WHERE user_id = $1", [u.id]);
      if (n.n >= MAX_SAVED) throw badRequest("You can keep up to 20 saved searches. Delete one first.");
      const dup = await one(db, "SELECT id FROM saved_searches WHERE user_id = $1 AND query = $2", [u.id, body.query]);
      if (dup) return { id: dup.id, existing: true };
      const r = await one(db, "INSERT INTO saved_searches (user_id, label, query) VALUES ($1, $2, $3) RETURNING id", [u.id, body.label, body.query]);
      return { id: r.id, existing: false };
    });
  });

  app.patch("/api/saved-searches/:id", async (req) => {
    const u = requireUser(req);
    const { id } = parse(idParam, req.params);
    const { alerts } = parse(z.object({ alerts: z.boolean() }), req.body);
    await tx(actorOf(req), async (db) => {
      const r = await db.query("UPDATE saved_searches SET alerts = $3 WHERE id = $1 AND user_id = $2", [id, u.id, alerts]);
      if (!r.rowCount) throw notFound();
    });
    return { ok: true };
  });

  app.delete("/api/saved-searches/:id", async (req) => {
    const u = requireUser(req);
    const { id } = parse(idParam, req.params);
    await tx(actorOf(req), (db) => db.query("DELETE FROM saved_searches WHERE id = $1 AND user_id = $2", [id, u.id]));
    return { ok: true };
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
