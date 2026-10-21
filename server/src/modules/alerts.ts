import { SYSTEM, many, one, tx } from "../lib/db.js";
import { NOTIFY, moneyVar, notify } from "../lib/i18n.js";
import { log } from "../lib/logger.js";
import { invalidateCatalog } from "../lib/cache.js";
import { filtersFrom, searchWhere } from "./catalog.js";

// Alerts that bring buyers back for the right reason: a phone they're looking for was just listed, or one
// they saved got cheaper. And the freshness rules that keep the market honest: listings expire after their
// period unless the seller renews them, with a reminder first.

/** At most this many saved-search alerts per person per day, however many phones are listed. */
const DAILY_ALERT_CAP = 10;
const REMIND_DAYS_BEFORE = 3;

/** A new listing went live: tell everyone whose saved search it matches, using the store's own search rules. */
export async function alertNewListing(listingId: string) {
  const l = await tx(SYSTEM, (db) => one(db, "SELECT id, seller_id, title, price_cents, currency, city FROM listings WHERE id = $1 AND status = 'active'", [listingId]));
  if (!l) return 0;
  const searches = await tx(SYSTEM, (db) =>
    many(
      db,
      `SELECT s.id, s.user_id, s.label, s.query FROM saved_searches s JOIN users u ON u.id = s.user_id
       WHERE s.alerts AND s.user_id <> $1 AND u.status = 'active'`,
      [l.seller_id],
    ),
  );
  let sent = 0;
  const told = new Set<string>(); // one alert per person, however many of their searches match
  for (const s of searches) {
    if (told.has(s.user_id)) continue;
    try {
      const f = await filtersFrom({ ...s.query, limit: 1 });
      const { where, params } = searchWhere(f);
      params.push(listingId);
      const hit = await tx(SYSTEM, async (db) => {
        const m = await one(db, `SELECT 1 FROM listings l JOIN products pr ON pr.id = l.product_id WHERE ${where} AND l.id = $${params.length}`, params);
        if (!m) return false;
        const today = await one(
          db,
          "SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND type = 'alert.search' AND created_at > now() - interval '1 day'",
          [s.user_id],
        );
        if (today.n >= DAILY_ALERT_CAP) return false;
        await notify(db, s.user_id, "alert.search", NOTIFY.searchMatch, { title: l.title, amount: moneyVar(l.price_cents, l.currency), city: l.city, label: s.label }, `/l/${l.id}`);
        await db.query("UPDATE saved_searches SET last_alert_at = now() WHERE id = $1", [s.id]);
        return true;
      });
      if (hit) {
        sent++;
        told.add(s.user_id);
      }
    } catch (err) {
      log.warn({ savedSearchId: s.id, err: (err as Error).message }, "saved search skipped");
    }
  }
  return sent;
}

/** A live listing got cheaper: tell the people who saved it. */
export async function alertPriceDrop(listingId: string, wasCents: number) {
  return tx(SYSTEM, async (db) => {
    const l = await one(db, "SELECT id, seller_id, title, price_cents, currency FROM listings WHERE id = $1 AND status = 'active'", [listingId]);
    if (!l || l.price_cents >= wasCents) return 0;
    const fans = await many(
      db,
      `SELECT f.user_id FROM favorites f JOIN users u ON u.id = f.user_id
       WHERE f.listing_id = $1 AND f.user_id <> $2 AND u.status = 'active'
         AND NOT EXISTS (SELECT 1 FROM notifications n WHERE n.user_id = f.user_id AND n.type = 'alert.price_drop' AND n.link = $3 AND n.created_at > now() - interval '1 day')`,
      [listingId, l.seller_id, `/l/${listingId}`],
    );
    for (const f of fans)
      await notify(db, f.user_id, "alert.price_drop", NOTIFY.priceDrop, { title: l.title, amount: moneyVar(l.price_cents, l.currency), was: moneyVar(wasCents, l.currency) }, `/l/${listingId}`);
    return fans.length;
  });
}

/** Expires listings past their period (with a reminder a few days before). Open deals keep going. */
export async function maintainListings() {
  const { expired, reminded } = await tx(SYSTEM, async (db) => {
    const soon = await many(
      db,
      `SELECT l.id, l.seller_id, l.title, ceil(extract(epoch FROM l.expires_at - now()) / 86400)::int AS days FROM listings l
       WHERE l.status = 'active' AND l.expires_at BETWEEN now() AND now() + make_interval(days => $1)
         AND NOT EXISTS (SELECT 1 FROM notifications n WHERE n.user_id = l.seller_id AND n.type = 'listing.expiring' AND n.link = '/sell/' || l.id || '/manage'
                           AND n.created_at > now() - interval '7 days')
       LIMIT 500`,
      [REMIND_DAYS_BEFORE],
    );
    for (const l of soon) await notify(db, l.seller_id, "listing.expiring", NOTIFY.expiring, { title: l.title, days: Math.max(1, l.days) }, `/sell/${l.id}/manage`);
    const gone = await many(db, "UPDATE listings SET status = 'expired', updated_at = now() WHERE status = 'active' AND expires_at <= now() RETURNING id, seller_id, title");
    for (const l of gone) {
      await db.query("UPDATE media SET is_public = false WHERE listing_id = $1 AND kind = 'photo'", [l.id]);
      await notify(db, l.seller_id, "listing.expired", NOTIFY.expired, { title: l.title }, `/sell/${l.id}/manage`);
    }
    return { expired: gone.length, reminded: soon.length };
  });
  if (expired) invalidateCatalog();
  return { expired, reminded };
}
