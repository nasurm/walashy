import type { FastifyRequest } from "fastify";
import { lookupHash } from "./crypto.js";
import { SYSTEM, tx } from "./db.js";
import { log } from "./logger.js";

export type TrackKind = "view" | "save" | "chat" | "whatsapp" | "call" | "share";

/** Who is looking: the account when signed in, else a salted hash of IP and browser (never stored raw). */
export function viewerKey(req: FastifyRequest): string {
  if (req.user) return `u:${req.user.id}`;
  return `a:${lookupHash(`viewer:${req.ip}:${req.headers["user-agent"] ?? ""}`).slice(0, 32)}`;
}

/**
 * Records what happened to a listing, at most once per viewer, kind and day, so the seller's numbers can't be
 * inflated by refreshing. The seller's own activity is never counted. Best effort: tracking never fails a request.
 */
export async function track(listingId: string, kind: TrackKind, req: FastifyRequest): Promise<boolean> {
  try {
    return await tx(SYSTEM, async (db) => {
      const r = await db.query(
        `INSERT INTO listing_events (listing_id, seller_id, actor_id, kind, viewer_key)
         SELECT l.id, l.seller_id, $3, $2, $4 FROM listings l WHERE l.id = $1 AND l.seller_id IS DISTINCT FROM $3::uuid
         ON CONFLICT (listing_id, kind, viewer_key, day) DO NOTHING`,
        [listingId, kind, req.user?.id ?? null, viewerKey(req)],
      );
      const counted = (r.rowCount ?? 0) > 0;
      if (counted && kind === "view") await db.query("UPDATE listings SET view_count = view_count + 1 WHERE id = $1", [listingId]);
      return counted;
    });
  } catch (err) {
    log.warn({ err: (err as Error).message, listingId, kind }, "tracking failed");
    return false;
  }
}
