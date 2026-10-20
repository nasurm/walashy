import type { Db } from "./db.js";
import { many } from "./db.js";

// Trust signals for people buyers and sellers are about to meet, all derived from what happened on
// Walashy: deals both sides confirmed, ratings from those deals, how fast and how often the seller
// answers, and whether their mobile number is verified. Needs the system role (reads across users),
// and returns aggregates only.

export type Trust = {
  sales: number;
  purchases: number;
  rating: { average: number | null; count: number };
  /** Median minutes to the seller's first answer, over the last 90 days (null below 3 conversations). */
  replyMinutes: number | null;
  /** Share of conversations the seller answered, 0–100 (null below 3 conversations). */
  replyRate: number | null;
  phoneVerified: boolean;
  verifiedShop: boolean;
  memberSince: string;
  badges: ("verified_shop" | "verified_number" | "fast_reply" | "trusted")[];
};

export async function trustOf(db: Db, userIds: string[]): Promise<Map<string, Trust>> {
  const ids = [...new Set(userIds)];
  const out = new Map<string, Trust>();
  if (!ids.length) return out;
  const rows = await many(
    db,
    // Reply speed counts conversations where the buyer wrote in Walashy chat (WhatsApp and call leads are
    // answered outside it), measured from the buyer's first message.
    `WITH asked AS (
       SELECT c.seller_id, min(m.created_at) AS first_ask,
              CASE WHEN c.seller_replied_at IS NOT NULL THEN greatest(c.seller_replied_at, min(m.created_at)) END AS seller_replied_at
       FROM conversations c JOIN messages m ON m.conversation_id = c.id AND m.sender_id = c.buyer_id AND m.kind = 'text'
       WHERE c.seller_id = ANY($1) AND c.created_at > now() - interval '90 days'
       GROUP BY c.id
     )
     SELECT u.id, u.seller_status, u.phone_hash IS NOT NULL AS phone_verified, u.created_at,
       (SELECT count(*)::int FROM conversations c WHERE c.seller_id = u.id AND c.deal_status = 'completed') AS sales,
       (SELECT count(*)::int FROM conversations c WHERE c.buyer_id = u.id AND c.deal_status = 'completed') AS purchases,
       (SELECT round(avg(rating)::numeric, 1)::float FROM reviews r WHERE r.reviewee_id = u.id AND r.hidden_at IS NULL) AS rating,
       (SELECT count(*)::int FROM reviews r WHERE r.reviewee_id = u.id AND r.hidden_at IS NULL) AS rating_count,
       (SELECT count(*)::int FROM asked c WHERE c.seller_id = u.id) AS asked,
       (SELECT count(*)::int FROM asked c WHERE c.seller_id = u.id AND c.seller_replied_at IS NOT NULL) AS answered,
       (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM c.seller_replied_at - c.first_ask) / 60)
          FROM asked c WHERE c.seller_id = u.id AND c.seller_replied_at IS NOT NULL) AS reply_minutes
     FROM users u WHERE u.id = ANY($1)`,
    [ids],
  );
  for (const r of rows) {
    const enough = r.asked >= 3;
    const replyMinutes = enough && r.reply_minutes != null ? Math.max(1, Math.round(r.reply_minutes)) : null;
    const replyRate = enough ? Math.min(100, Math.round((r.answered / r.asked) * 100)) : null;
    const t: Trust = {
      sales: r.sales,
      purchases: r.purchases,
      rating: { average: r.rating, count: r.rating_count },
      replyMinutes,
      replyRate,
      phoneVerified: r.phone_verified,
      verifiedShop: r.seller_status === "verified",
      memberSince: r.created_at,
      badges: [],
    };
    if (t.verifiedShop) t.badges.push("verified_shop");
    if (t.phoneVerified) t.badges.push("verified_number");
    if (replyMinutes != null && replyMinutes <= 60 && (replyRate ?? 0) >= 80) t.badges.push("fast_reply");
    if (t.sales >= 3 && (t.rating.average ?? 0) >= 4.5) t.badges.push("trusted");
    out.set(r.id, t);
  }
  return out;
}
