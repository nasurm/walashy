import { payments, type ProviderEvent } from "../adapters/payments/index.js";
import { config } from "../config.js";
import { audit } from "../lib/audit.js";
import { invalidateCatalog } from "../lib/cache.js";
import { SYSTEM, many, one, tx, type Db } from "../lib/db.js";
import { AppError, conflict, notFound } from "../lib/errors.js";
import { NOTIFY, formatMoney, notify } from "../lib/i18n.js";
import { enqueue } from "../lib/jobs.js";
import { log } from "../lib/logger.js";
import { getFees, platformFee, type Fees } from "../lib/money.js";

// ---------------------------------------------------------------------------
// Inventory. Every change goes through these two functions.
// ---------------------------------------------------------------------------

/** Atomically takes `qty` units. Returns false (and changes nothing) if not enough are available. */
export async function reserveStock(db: Db, listingId: string, qty: number): Promise<boolean> {
  const r = await db.query(
    `UPDATE listings SET quantity_available = quantity_available - $2,
       status = CASE WHEN quantity_available - $2 = 0 THEN 'sold_out' ELSE status END, updated_at = now()
     WHERE id = $1 AND status = 'active' AND quantity_available >= $2`,
    [listingId, qty],
  );
  if (r.rowCount) invalidateCatalog();
  return r.rowCount === 1;
}

export async function releaseStock(db: Db, listingId: string, qty: number): Promise<void> {
  await db.query(
    `UPDATE listings SET quantity_available = LEAST(quantity_total, quantity_available + $2),
       status = CASE WHEN status = 'sold_out' THEN 'active' ELSE status END, updated_at = now()
     WHERE id = $1`,
    [listingId, qty],
  );
  invalidateCatalog();
}

async function releaseOrder(db: Db, orderId: string, reason: string) {
  const o = await one(db, "UPDATE orders SET status = 'cancelled', cancelled_at = now() WHERE id = $1 AND status = 'pending_payment' RETURNING id", [orderId]);
  if (!o) return false;
  for (const it of await many(db, "SELECT listing_id, quantity FROM order_items WHERE order_id = $1", [orderId])) {
    await releaseStock(db, it.listing_id, it.quantity);
  }
  await audit(db, { actorType: "system", action: "order.released", targetType: "order", targetId: orderId, details: { reason } });
  return true;
}

// ---------------------------------------------------------------------------
// Offers: matching and acceptance
// ---------------------------------------------------------------------------

/**
 * SQL for "offer o is eligible for listing l". Shared by seller views, sell now and auto-accept
 * so all three agree on what a valid matching offer is.
 */
export const ELIGIBLE = `
  o.status = 'active' AND o.expires_at > now() AND l.status = 'active'
  AND o.product_id = l.product_id AND (o.listing_id IS NULL OR o.listing_id = l.id)
  AND condition_rank(l.condition) >= condition_rank(o.min_condition)
  AND l.quantity_available >= o.quantity AND o.buyer_id <> l.seller_id
  AND (
    (o.delivery_mode IN ('delivery', 'either') AND l.delivery_available AND l.delivery_fee_cents <= o.max_delivery_fee_cents)
    OR (o.delivery_mode IN ('pickup', 'either') AND l.pickup_available AND (o.city = '' OR lower(o.city) = lower(l.city)))
  )`;

/** Highest unit price first; equal prices go to the earliest authorized offer. */
export const BEST_ORDER = "o.unit_price_cents DESC, o.authorized_at ASC, o.id ASC";

export type OfferQuote = {
  offerId: string;
  quantity: number;
  unitPriceCents: number;
  fulfillment: "pickup" | "delivery";
  deliveryFeeCents: number;
  subtotalCents: number;
  platformFeeCents: number;
  netCents: number;
  netPerUnitCents: number;
  expiresAt: string;
  minCondition: string;
  city: string;
};

export function quoteOffer(o: any, l: any, fees: Fees): OfferQuote {
  const pickupOk = l.pickup_available && (o.city === "" || o.city.toLowerCase() === l.city.toLowerCase());
  const fulfillment: "pickup" | "delivery" =
    o.delivery_mode === "pickup" ? "pickup" : o.delivery_mode === "delivery" ? "delivery" : pickupOk ? "pickup" : "delivery";
  const deliveryFee = fulfillment === "delivery" ? l.delivery_fee_cents : 0;
  const subtotal = o.unit_price_cents * o.quantity;
  const fee = platformFee(subtotal, fees, o.quantity);
  const net = subtotal + deliveryFee - fee;
  return {
    offerId: o.id,
    quantity: o.quantity,
    unitPriceCents: o.unit_price_cents,
    fulfillment,
    deliveryFeeCents: deliveryFee,
    subtotalCents: subtotal,
    platformFeeCents: fee,
    netCents: net,
    netPerUnitCents: Math.floor(net / o.quantity),
    expiresAt: o.expires_at,
    minCondition: o.min_condition,
    city: o.city,
  };
}

export async function eligibleOffers(db: Db, listingId: string, limit = 20) {
  const l = await one(db, "SELECT * FROM listings WHERE id = $1", [listingId]);
  if (!l) throw notFound();
  const fees = await getFees(db);
  const offers = await many(db, `SELECT o.* FROM offers o, listings l WHERE l.id = $1 AND ${ELIGIBLE} ORDER BY ${BEST_ORDER} LIMIT $2`, [listingId, limit]);
  return { listing: l, fees, quotes: offers.map((o) => quoteOffer(o, l, fees)) };
}

/**
 * Accepts an offer for a listing. Called for "Sell now" (after the seller confirmed this exact
 * offer and price) and by the worker for a seller-enabled auto-accept rule. Locks the listing and
 * the offer, re-checks eligibility, and refuses if a better offer exists than the one confirmed.
 * Payment capture happens after commit (never while holding row locks).
 */
export async function acceptOffer(p: {
  listingId: string;
  offerId: string;
  sellerId: string;
  by: "seller" | "auto_rule";
  expectedUnitPriceCents?: number;
  ip?: string;
  requestId?: string;
}): Promise<{ orderId: string }> {
  const accepted = await tx(SYSTEM, async (db) => {
    const l = await one(db, "SELECT * FROM listings WHERE id = $1 FOR UPDATE", [p.listingId]);
    if (!l || l.seller_id !== p.sellerId) throw notFound("Listing not found.");
    const o = await one(db, "SELECT * FROM offers WHERE id = $1 FOR UPDATE", [p.offerId]);
    if (!o) throw notFound("Offer not found.");
    const ok = await one(db, `SELECT 1 FROM offers o, listings l WHERE o.id = $1 AND l.id = $2 AND ${ELIGIBLE}`, [p.offerId, p.listingId]);
    if (!ok) throw conflict("This offer is no longer available. It may have expired, been withdrawn or been accepted by someone else.");
    const best = await one(db, `SELECT o.id, o.unit_price_cents FROM offers o, listings l WHERE l.id = $1 AND ${ELIGIBLE} ORDER BY ${BEST_ORDER} LIMIT 1`, [p.listingId]);
    if (best.id !== o.id)
      throw new AppError(409, "better_offer", "A better offer just arrived. Review it before selling.", { bestOfferId: best.id, bestUnitPriceCents: best.unit_price_cents });
    if (p.expectedUnitPriceCents !== undefined && p.expectedUnitPriceCents !== o.unit_price_cents)
      throw conflict("The offer changed. Review it again before selling.");

    const fees = await getFees(db);
    const q = quoteOffer(o, l, fees);
    if (!(await reserveStock(db, l.id, o.quantity))) throw conflict("Not enough stock left for this offer.");
    const pay = await one(db, "SELECT * FROM payments WHERE id = $1", [o.payment_id]);
    if (!pay || pay.status !== "authorized") throw conflict("The buyer's payment authorization is no longer valid.");
    await db.query("UPDATE offers SET status = 'accepted', accepted_listing_id = $2, accepted_by = $3, updated_at = now() WHERE id = $1", [o.id, l.id, p.by]);
    const order = await one(
      db,
      `INSERT INTO orders (offer_id, payment_id, buyer_id, seller_id, fulfillment, subtotal_cents, delivery_fee_cents, platform_fee_cents, seller_net_cents, currency)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
      [o.id, pay.id, o.buyer_id, l.seller_id, q.fulfillment, q.subtotalCents, q.deliveryFeeCents, q.platformFeeCents, q.netCents, o.currency],
    );
    await db.query("INSERT INTO order_items (order_id, listing_id, title, quantity, unit_price_cents) VALUES ($1, $2, $3, $4, $5)", [
      order.id, l.id, l.title, o.quantity, o.unit_price_cents,
    ]);
    await audit(db, {
      actorId: l.seller_id,
      actorType: p.by === "seller" ? "user" : "auto_rule",
      action: p.by === "seller" ? "offer.accepted" : "offer.auto_accepted",
      targetType: "offer",
      targetId: o.id,
      details: { listingId: l.id, orderId: order.id, unitPriceCents: o.unit_price_cents, quantity: o.quantity, netCents: q.netCents, rule: p.by === "auto_rule" ? { minNetCents: l.auto_accept_min_net_cents } : undefined },
      ip: p.ip,
      requestId: p.requestId,
    });
    const amount = formatMoney(o.unit_price_cents, o.currency);
    await notify(db, o.buyer_id, "offer.accepted", NOTIFY.offerAccepted, { title: l.title, amount }, `/orders/${order.id}`);
    if (p.by === "auto_rule") await notify(db, l.seller_id, "offer.auto_accepted", NOTIFY.offerAutoAccepted, { title: l.title, amount }, `/orders/${order.id}`);
    return { orderId: order.id, ref: pay.provider_ref, amount: q.subtotalCents + q.deliveryFeeCents };
  });

  // Capture outside the transaction; the payment.succeeded / payment.failed webhook settles the order.
  const res = await payments.capture(accepted.ref, accepted.amount).catch((err) => {
    log.error({ err: err.message }, "capture call failed; reconciliation will settle it");
    return { ok: false };
  });
  if (!res.ok) log.warn({ orderId: accepted.orderId }, "offer capture declined");
  return { orderId: accepted.orderId };
}

// ---------------------------------------------------------------------------
// Payment events (webhooks and reconciliation). Idempotent per (provider, event id), and every
// transition checks the current state, so duplicates and out-of-order events are harmless.
// ---------------------------------------------------------------------------

export async function applyPaymentEvent(event: ProviderEvent, provider = payments.name): Promise<{ duplicate: boolean }> {
  const followUps: (() => Promise<void>)[] = [];
  const result = await tx(SYSTEM, async (db) => {
    const ins = await db.query(
      "INSERT INTO payment_events (provider, event_id, type, payload) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING id",
      [provider, event.id, event.type, event],
    );
    if (!ins.rowCount) return { duplicate: true };
    await handleEvent(db, event, provider, followUps);
    await db.query("UPDATE payment_events SET processed_at = now() WHERE id = $1", [ins.rows[0].id]);
    return { duplicate: false };
  });
  for (const f of followUps) await f().catch((err) => log.error({ err: err.message }, "payment follow-up failed"));
  return result;
}

async function handleEvent(db: Db, e: ProviderEvent, provider: string, followUps: (() => Promise<void>)[]) {
  if (e.type.startsWith("payout.")) {
    const status = e.type === "payout.paid" ? "paid" : "failed";
    await db.query("UPDATE payouts SET status = $2, provider_ref = $3, updated_at = now() WHERE id = $1 AND status IN ('pending', 'in_transit')", [
      e.data.payout_id, status, e.data.payout_ref,
    ]);
    return;
  }
  const pay = await one(db, "SELECT * FROM payments WHERE provider = $1 AND provider_ref = $2 FOR UPDATE", [provider, e.data.ref]);
  if (!pay) {
    log.warn({ type: e.type }, "payment event for unknown payment");
    return;
  }
  const setPay = (status: string, extra = "") =>
    db.query(`UPDATE payments SET status = $2, updated_at = now() ${extra} WHERE id = $1`, [pay.id, status]);

  switch (e.type) {
    case "payment.authorized": {
      if (pay.status !== "created") return;
      await setPay("authorized");
      if (pay.purpose === "offer") {
        const o = await one(
          db,
          "UPDATE offers SET status = 'active', authorized_at = now(), updated_at = now() WHERE payment_id = $1 AND status = 'pending_authorization' RETURNING id, product_id, expires_at",
          [pay.id],
        );
        if (o) {
          await enqueue(db, "offers.match", { productId: o.product_id, offerId: o.id });
          await enqueue(db, "offers.expire", { offerId: o.id }, { runAt: new Date(o.expires_at) });
        }
      }
      return;
    }
    case "payment.succeeded": {
      if (!["created", "authorized"].includes(pay.status)) return;
      await db.query("UPDATE payments SET status = 'succeeded', amount_captured_cents = $2, updated_at = now() WHERE id = $1", [pay.id, e.data.amount_cents ?? pay.amount_cents]);
      if (pay.purpose === "checkout") await markCheckoutPaid(db, pay, followUps);
      else await markOfferOrderPaid(db, pay);
      return;
    }
    case "payment.failed":
    case "payment.expired":
    case "payment.cancelled": {
      if (!["created", "authorized"].includes(pay.status)) return;
      const status = e.type === "payment.failed" ? "failed" : e.type === "payment.expired" ? "expired" : "cancelled";
      await db.query("UPDATE payments SET status = $2, failure_reason = $3, updated_at = now() WHERE id = $1", [pay.id, status, e.data.reason ?? null]);
      if (pay.purpose === "checkout") {
        const c = await one(db, "UPDATE checkouts SET status = 'cancelled' WHERE payment_id = $1 AND status = 'pending_payment' RETURNING id, buyer_id", [pay.id]);
        if (c) {
          for (const o of await many(db, "SELECT id FROM orders WHERE checkout_id = $1", [c.id])) await releaseOrder(db, o.id, `payment ${status}`);
          if (status === "failed") await notify(db, c.buyer_id, "payment.failed", NOTIFY.paymentFailed, {}, `/checkout/${c.id}`);
        }
      } else {
        // Offer payment: the authorization never completed, was voided/expired, or capture failed.
        const o = await one(db, "SELECT * FROM offers WHERE payment_id = $1 FOR UPDATE", [pay.id]);
        if (!o) return;
        const order = await one(db, "SELECT id FROM orders WHERE offer_id = $1 AND status = 'pending_payment'", [o.id]);
        if (order) {
          // Accepted, but capture failed: the sale doesn't happen and the stock goes back.
          await releaseOrder(db, order.id, `offer payment ${status}`);
          await db.query("UPDATE offers SET status = 'failed', updated_at = now() WHERE id = $1", [o.id]);
          await notify(db, o.buyer_id, "offer.failed", NOTIFY.offerFailed, {}, `/orders/${order.id}`);
        } else if (["pending_authorization", "active"].includes(o.status)) {
          await db.query("UPDATE offers SET status = $2, updated_at = now() WHERE id = $1", [o.id, status === "failed" ? "failed" : "cancelled"]);
        }
      }
      return;
    }
    case "refund.succeeded":
    case "refund.failed": {
      const ok = e.type === "refund.succeeded";
      const r = await one(db, "UPDATE refunds SET status = $2, provider_ref = $3, updated_at = now() WHERE id = $1 AND status = 'pending' RETURNING *", [
        e.data.refund_id, ok ? "succeeded" : "failed", e.data.refund_ref,
      ]);
      if (!r || !ok) return;
      const p2 = await one(
        db,
        `UPDATE payments SET amount_refunded_cents = amount_refunded_cents + $2,
           status = CASE WHEN amount_refunded_cents + $2 >= amount_captured_cents THEN 'refunded' ELSE 'partially_refunded' END, updated_at = now()
         WHERE id = $1 RETURNING currency`,
        [pay.id, r.amount_cents],
      );
      const order = await one(db, "SELECT * FROM orders WHERE id = $1", [r.order_id]);
      const refundedForOrder = (await one(db, "SELECT coalesce(sum(amount_cents), 0)::int AS s FROM refunds WHERE order_id = $1 AND status = 'succeeded'", [order.id])).s;
      if (refundedForOrder >= order.subtotal_cents + order.delivery_fee_cents) {
        await db.query("UPDATE orders SET status = 'refunded' WHERE id = $1", [order.id]);
        await db.query("UPDATE payouts SET status = 'on_hold', updated_at = now() WHERE order_id = $1 AND status = 'pending'", [order.id]);
      }
      await notify(db, order.buyer_id, "refund", NOTIFY.refunded, { amount: formatMoney(r.amount_cents, p2.currency) }, `/orders/${order.id}`);
      return;
    }
    case "dispute.created": {
      await db.query("UPDATE payments SET status = 'disputed', updated_at = now() WHERE id = $1", [pay.id]);
      const orders = await many(db, "SELECT id FROM orders WHERE payment_id = $1", [pay.id]);
      await db.query(
        `INSERT INTO disputes (payment_id, order_id, provider_ref, reason, amount_cents) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (provider_ref) DO NOTHING`,
        [pay.id, orders[0]?.id ?? null, e.data.dispute_ref, e.data.reason ?? null, e.data.amount_cents ?? pay.amount_captured_cents],
      );
      for (const o of orders) {
        await db.query("UPDATE orders SET status = 'disputed' WHERE id = $1 AND status NOT IN ('refunded', 'cancelled')", [o.id]);
        await db.query("UPDATE payouts SET status = 'on_hold', updated_at = now() WHERE order_id = $1 AND status = 'pending'", [o.id]);
      }
      return;
    }
    case "dispute.closed": {
      const won = e.data.dispute_status === "won";
      const d = await one(db, "UPDATE disputes SET status = $2, updated_at = now() WHERE provider_ref = $1 AND status = 'open' RETURNING *", [e.data.dispute_ref, won ? "won" : "lost"]);
      if (!d) return;
      await db.query("UPDATE payments SET status = $2, updated_at = now() WHERE id = $1", [pay.id, won ? "succeeded" : "refunded"]);
      for (const o of await many(db, "SELECT * FROM orders WHERE payment_id = $1 AND status = 'disputed'", [pay.id])) {
        const back = won ? (o.completed_at ? "completed" : o.shipped_at ? "shipped" : "paid") : "refunded";
        await db.query("UPDATE orders SET status = $2 WHERE id = $1", [o.id, back]);
        if (won) await db.query("UPDATE payouts SET status = 'pending', updated_at = now() WHERE order_id = $1 AND status = 'on_hold'", [o.id]);
      }
      return;
    }
  }
}

async function markCheckoutPaid(db: Db, pay: any, followUps: (() => Promise<void>)[]) {
  const c = await one(db, "SELECT * FROM checkouts WHERE payment_id = $1 FOR UPDATE", [pay.id]);
  if (!c || c.status === "paid") return;
  const orders = await many(db, "SELECT * FROM orders WHERE checkout_id = $1 ORDER BY id FOR UPDATE", [c.id]);
  let unfulfillable = 0;
  for (const o of orders) {
    if (o.status === "cancelled") {
      // The reservation expired before the payment landed. Re-reserve if stock allows; otherwise refund.
      const items = await many(db, "SELECT listing_id, quantity FROM order_items WHERE order_id = $1 ORDER BY listing_id", [o.id]);
      const taken: typeof items = [];
      for (const it of items) {
        if (await reserveStock(db, it.listing_id, it.quantity)) taken.push(it);
        else break;
      }
      if (taken.length !== items.length) {
        for (const it of taken) await releaseStock(db, it.listing_id, it.quantity);
        unfulfillable += o.subtotal_cents + o.delivery_fee_cents;
        await db.query("UPDATE orders SET status = 'refunded' WHERE id = $1", [o.id]);
        const refund = await one(
          db,
          "INSERT INTO refunds (payment_id, order_id, amount_cents, reason, requested_by) VALUES ($1, $2, $3, 'stock_unavailable_after_late_payment', $4) RETURNING id",
          [pay.id, o.id, o.subtotal_cents + o.delivery_fee_cents, o.buyer_id],
        );
        followUps.push(async () => {
          await payments.refund(pay.provider_ref, o.subtotal_cents + o.delivery_fee_cents, refund.id);
        });
        continue;
      }
    } else if (o.status !== "pending_payment") continue;
    await db.query("UPDATE orders SET status = 'paid', paid_at = now(), reservation_expires_at = NULL WHERE id = $1", [o.id]);
    const first = await one(db, "SELECT title FROM order_items WHERE order_id = $1 LIMIT 1", [o.id]);
    const listingDays = await one(db, "SELECT max(l.delivery_days) AS d FROM order_items i JOIN listings l ON l.id = i.listing_id WHERE i.order_id = $1", [o.id]);
    await notify(db, o.seller_id, "order.paid", NOTIFY.orderPaid, { title: first.title, days: listingDays.d ?? 3 }, `/orders/${o.id}`);
    await notify(db, o.buyer_id, "order.confirmed", NOTIFY.orderConfirmed, { title: first.title }, `/orders/${o.id}`);
  }
  await db.query("UPDATE checkouts SET status = 'paid' WHERE id = $1", [c.id]);
  await audit(db, { actorType: "system", action: "checkout.paid", targetType: "checkout", targetId: c.id, details: { unfulfillableCents: unfulfillable } });
}

async function markOfferOrderPaid(db: Db, pay: any) {
  const o = await one(db, "SELECT * FROM orders WHERE payment_id = $1 AND offer_id IS NOT NULL FOR UPDATE", [pay.id]);
  if (!o || o.status !== "pending_payment") return;
  await db.query("UPDATE orders SET status = 'paid', paid_at = now() WHERE id = $1", [o.id]);
  await db.query("UPDATE offers SET status = 'fulfilled', updated_at = now() WHERE id = $1", [o.offer_id]);
  const item = await one(db, "SELECT i.title, l.delivery_days FROM order_items i JOIN listings l ON l.id = i.listing_id WHERE i.order_id = $1", [o.id]);
  await notify(db, o.seller_id, "order.paid", NOTIFY.orderPaid, { title: item.title, days: item.delivery_days }, `/orders/${o.id}`);
  await notify(db, o.buyer_id, "order.confirmed", NOTIFY.orderConfirmed, { title: item.title }, `/orders/${o.id}`);
}

/** Cancels an unpaid checkout and releases its reservations (expiry job or buyer cancel). */
export async function cancelCheckout(checkoutId: string, reason: string) {
  const ref = await tx(SYSTEM, async (db) => {
    const c = await one(db, "SELECT c.*, p.provider_ref FROM checkouts c LEFT JOIN payments p ON p.id = c.payment_id WHERE c.id = $1 FOR UPDATE OF c", [checkoutId]);
    if (!c || c.status !== "pending_payment") return null;
    return c.provider_ref as string | null;
  });
  // Ask the provider to expire the session first, so a late payment can't succeed after release.
  if (ref) await payments.cancel(ref).catch(() => {});
  await tx(SYSTEM, async (db) => {
    const c = await one(db, "UPDATE checkouts SET status = 'cancelled' WHERE id = $1 AND status = 'pending_payment' RETURNING id, payment_id", [checkoutId]);
    if (!c) return;
    await db.query("UPDATE payments SET status = 'cancelled', updated_at = now() WHERE id = $1 AND status = 'created'", [c.payment_id]);
    for (const o of await many(db, "SELECT id FROM orders WHERE checkout_id = $1", [checkoutId])) await releaseOrder(db, o.id, reason);
  });
}

export const reservationMinutes = () => config.CHECKOUT_RESERVATION_MINUTES;
