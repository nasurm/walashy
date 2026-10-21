import { payments, type ProviderEvent } from "../adapters/payments/index.js";
import { config } from "../config.js";
import { audit } from "../lib/audit.js";
import { invalidateCatalog } from "../lib/cache.js";
import { decrypt } from "../lib/crypto.js";
import { SYSTEM, many, one, tx, type Db } from "../lib/db.js";
import { AppError, conflict, notFound } from "../lib/errors.js";
import { NOTIFY, moneyVar, notify } from "../lib/i18n.js";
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

/**
 * Who pays, as the provider's invoice wants it. Paylink requires a mobile number (features.payerMobile): the
 * sign-in phone if there is one, else the contact mobile given for payments (PUT /api/me/pay-mobile).
 */
export async function payerOf(db: Db, userId: string) {
  const u = await one(db, "SELECT display_name, phone_enc, pay_mobile_enc, email_enc FROM users WHERE id = $1", [userId]);
  const mobile = u.phone_enc ?? u.pay_mobile_enc;
  const payer = { name: u.display_name as string, mobile: mobile ? decrypt(mobile) : null, email: u.email_enc ? decrypt(u.email_enc) : null };
  if (payments.features.payerMobile && !payer.mobile) throw new AppError(422, "phone_required", "Add a mobile number for the payment page, then try again.");
  return payer;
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

/**
 * Pay-later offers (no card hold) cost nothing to place, so buyers who let an accepted one lapse unpaid are kept out
 * for a while: their offers aren't auto-accepted and they can't make new ones (see POST /api/offers).
 */
export const LAPSE_BLOCK_DAYS = 7;
export const NOT_LAPSED_BUYER = `NOT EXISTS (
  SELECT 1 FROM offers lo WHERE lo.buyer_id = o.buyer_id AND lo.status = 'expired' AND lo.accepted_listing_id IS NOT NULL
    AND lo.updated_at > now() - interval '${LAPSE_BLOCK_DAYS} days')`;

/** After a buyer lets an accepted pay-later offer lapse, their other unpaid offers are withdrawn too. */
async function withdrawUnpaidOffers(db: Db, buyerId: string) {
  await db.query("UPDATE offers SET status = 'cancelled', updated_at = now() WHERE buyer_id = $1 AND status = 'active' AND payment_id IS NULL", [buyerId]);
}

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
 * the offer and re-checks eligibility. A seller may pick any eligible offer (an unpaid high offer must not
 * block the real ones); the automatic rule only ever takes the best offer from a buyer in good standing.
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
    if (p.by === "auto_rule") {
      const best = await one(
        db,
        `SELECT o.id, o.unit_price_cents FROM offers o, listings l WHERE l.id = $1 AND ${ELIGIBLE} AND ${NOT_LAPSED_BUYER} ORDER BY ${BEST_ORDER} LIMIT 1`,
        [p.listingId],
      );
      if (best?.id !== o.id)
        throw new AppError(409, "better_offer", "A better offer just arrived. Review it before selling.", { bestOfferId: best?.id, bestUnitPriceCents: best?.unit_price_cents });
    }
    if (p.expectedUnitPriceCents !== undefined && p.expectedUnitPriceCents !== o.unit_price_cents)
      throw conflict("The offer changed. Review it again before selling.");

    const fees = await getFees(db);
    const q = quoteOffer(o, l, fees);
    if (!(await reserveStock(db, l.id, o.quantity))) throw conflict("Not enough stock left for this offer.");
    // With a card hold the buyer's authorization is captured below; without one (Paylink) the buyer pays now,
    // within OFFER_PAYMENT_HOURS, while the stock stays reserved for them.
    const held = !!o.payment_id;
    let pay = held ? await one(db, "SELECT * FROM payments WHERE id = $1", [o.payment_id]) : null;
    if (held && (!pay || pay.status !== "authorized")) throw conflict("The buyer's payment authorization is no longer valid.");
    if (!held)
      pay = await one(
        db,
        `INSERT INTO payments (provider, payer_id, purpose, capture_method, amount_cents, currency) VALUES ($1, $2, 'offer', 'automatic', $3, $4) RETURNING *`,
        [payments.name, o.buyer_id, q.subtotalCents + q.deliveryFeeCents, o.currency],
      );
    const payBy = held ? null : new Date(Date.now() + config.OFFER_PAYMENT_HOURS * 3_600_000);
    await db.query("UPDATE offers SET status = 'accepted', accepted_listing_id = $2, accepted_by = $3, payment_id = $4, updated_at = now() WHERE id = $1", [o.id, l.id, p.by, pay.id]);
    const order = await one(
      db,
      `INSERT INTO orders (offer_id, payment_id, buyer_id, seller_id, fulfillment, subtotal_cents, delivery_fee_cents, platform_fee_cents, seller_net_cents, currency, reservation_expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
      [o.id, pay.id, o.buyer_id, l.seller_id, q.fulfillment, q.subtotalCents, q.deliveryFeeCents, q.platformFeeCents, q.netCents, o.currency, payBy],
    );
    if (payBy) await enqueue(db, "orders.expire_unpaid", { orderId: order.id }, { runAt: payBy });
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
    const amount = moneyVar(o.unit_price_cents, o.currency);
    if (held) await notify(db, o.buyer_id, "offer.accepted", NOTIFY.offerAccepted, { title: l.title, amount }, `/orders/${order.id}`);
    else await notify(db, o.buyer_id, "offer.accepted", NOTIFY.offerAcceptedPay, { title: l.title, amount, hours: config.OFFER_PAYMENT_HOURS }, `/orders/${order.id}`);
    if (p.by === "auto_rule") await notify(db, l.seller_id, "offer.auto_accepted", NOTIFY.offerAutoAccepted, { title: l.title, amount }, `/orders/${order.id}`);
    return { orderId: order.id, ref: pay.provider_ref, amount: q.subtotalCents + q.deliveryFeeCents, held };
  });
  // Pay-after-acceptance: the buyer opens the payment page from the order (POST /api/orders/:id/pay).
  if (!accepted.held) return { orderId: accepted.orderId };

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
      // A payment that lands after we gave up on it (cancelled/expired) is still real money: record it,
      // and the order logic below keeps the sale if stock allows or refunds it.
      if (!["created", "authorized", "cancelled", "expired"].includes(pay.status)) return;
      // Never fulfil on less money than was asked: a short payment waits for staff instead. (A held card is
      // captured for the final amount, which can be below the authorization, so this is for direct payments.)
      if (pay.capture_method === "automatic" && e.data.amount_cents !== undefined && e.data.amount_cents < pay.amount_cents) {
        await db.query("UPDATE payments SET failure_reason = 'amount_short', updated_at = now() WHERE id = $1", [pay.id]);
        await audit(db, { actorType: "system", action: "payment.amount_short", targetType: "payment", targetId: pay.id, details: { expected: pay.amount_cents, received: e.data.amount_cents } });
        log.error({ paymentId: pay.id, expected: pay.amount_cents, received: e.data.amount_cents }, "payment amount short; not fulfilling");
        return;
      }
      await db.query("UPDATE payments SET status = 'succeeded', amount_captured_cents = $2, updated_at = now() WHERE id = $1", [pay.id, e.data.amount_cents ?? pay.amount_cents]);
      if (pay.purpose === "checkout") await markCheckoutPaid(db, pay, followUps);
      else await markOfferOrderPaid(db, pay, followUps);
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
        const order = await one(db, "SELECT id, reservation_expires_at FROM orders WHERE offer_id = $1 AND status = 'pending_payment'", [o.id]);
        if (order && order.reservation_expires_at && new Date(order.reservation_expires_at) <= new Date()) {
          // Pay-after-acceptance: the buyer's time ran out and we closed the payment page.
          await releaseOrder(db, order.id, "offer_payment_lapsed");
          await db.query("UPDATE offers SET status = 'expired', updated_at = now() WHERE id = $1", [o.id]);
          await withdrawUnpaidOffers(db, o.buyer_id);
          const item = await one(db, "SELECT title FROM order_items WHERE order_id = $1", [order.id]);
          await notify(db, o.buyer_id, "offer.lapsed", NOTIFY.offerPaymentLapsed, { title: item.title }, `/orders/${order.id}`);
        } else if (order) {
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
      await notify(db, order.buyer_id, "refund", NOTIFY.refunded, { amount: moneyVar(r.amount_cents, p2.currency) }, `/orders/${order.id}`);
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
        followUps.push(() => requestRefund(pay.provider_ref, o.subtotal_cents + o.delivery_fee_cents, refund.id));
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

/**
 * Starts a refund recorded in `refunds`. Providers without a refund API (Paylink) leave it pending: staff refund
 * in the provider's dashboard, then confirm it in the console, which settles it like a refund webhook.
 */
export async function requestRefund(providerRef: string, amountCents: number, refundId: string) {
  if (!payments.features.apiRefunds) {
    log.warn({ refundId, amountCents }, "refund waiting for staff: refund it in the payment provider's dashboard, then confirm it in the console");
    return;
  }
  await payments.refund(providerRef, amountCents, refundId);
}

async function markOfferOrderPaid(db: Db, pay: any, followUps: (() => Promise<void>)[]) {
  const o = await one(db, "SELECT * FROM orders WHERE payment_id = $1 AND offer_id IS NOT NULL FOR UPDATE", [pay.id]);
  if (!o) return;
  if (o.status === "cancelled") {
    // Paid after the hold lapsed: keep the sale if the stock is still there, otherwise refund in full.
    const it = await one(db, "SELECT listing_id, quantity FROM order_items WHERE order_id = $1", [o.id]);
    if (!(await reserveStock(db, it.listing_id, it.quantity))) {
      await db.query("UPDATE orders SET status = 'refunded' WHERE id = $1", [o.id]);
      const refund = await one(
        db,
        "INSERT INTO refunds (payment_id, order_id, amount_cents, reason, requested_by) VALUES ($1, $2, $3, 'stock_unavailable_after_late_payment', $4) RETURNING id",
        [pay.id, o.id, o.subtotal_cents + o.delivery_fee_cents, o.buyer_id],
      );
      followUps.push(() => requestRefund(pay.provider_ref, o.subtotal_cents + o.delivery_fee_cents, refund.id));
      return;
    }
  } else if (o.status !== "pending_payment") return;
  await db.query("UPDATE orders SET status = 'paid', paid_at = now(), reservation_expires_at = NULL WHERE id = $1", [o.id]);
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
  if (ref && (await settleIfPaid(ref))) return;
  await tx(SYSTEM, async (db) => {
    const c = await one(db, "UPDATE checkouts SET status = 'cancelled' WHERE id = $1 AND status = 'pending_payment' RETURNING id, payment_id", [checkoutId]);
    if (!c) return;
    await db.query("UPDATE payments SET status = 'cancelled', updated_at = now() WHERE id = $1 AND status = 'created'", [c.payment_id]);
    for (const o of await many(db, "SELECT id FROM orders WHERE checkout_id = $1", [checkoutId])) await releaseOrder(db, o.id, reason);
  });
}

/**
 * If the provider says this payment went through (it raced our cancel, or its webhook is late), applies it
 * and returns true, so the caller doesn't release what was just paid for.
 */
export async function settleIfPaid(ref: string): Promise<boolean> {
  const remote = await payments.retrieve(ref).catch(() => null);
  if (remote?.status !== "succeeded") return false;
  await applyPaymentEvent({
    id: `reconcile:${ref}:succeeded`,
    type: "payment.succeeded",
    created: Math.floor(Date.now() / 1000),
    data: { ref, amount_cents: remote.amountCapturedCents || undefined, reason: "reconciled" },
  });
  return true;
}

/** An accepted offer the buyer didn't pay for in time (pay-after-acceptance): the stock goes back on sale. */
export async function expireUnpaidOfferOrder(orderId: string) {
  const ref = await tx(SYSTEM, async (db) => {
    const o = await one(
      db,
      "SELECT o.status, o.reservation_expires_at, p.provider_ref FROM orders o JOIN payments p ON p.id = o.payment_id WHERE o.id = $1 AND o.offer_id IS NOT NULL",
      [orderId],
    );
    if (!o || o.status !== "pending_payment" || new Date(o.reservation_expires_at) > new Date()) return undefined;
    return (o.provider_ref as string | null) ?? null;
  });
  if (ref === undefined) return;
  if (ref) {
    await payments.cancel(ref).catch(() => {});
    if (await settleIfPaid(ref)) return;
  }
  await tx(SYSTEM, async (db) => {
    const o = await one(db, "SELECT * FROM orders WHERE id = $1 FOR UPDATE", [orderId]);
    if (!o || o.status !== "pending_payment") return;
    if (!(await releaseOrder(db, orderId, "offer_payment_lapsed"))) return;
    await db.query("UPDATE payments SET status = 'expired', updated_at = now() WHERE id = $1 AND status = 'created'", [o.payment_id]);
    await db.query("UPDATE offers SET status = 'expired', updated_at = now() WHERE id = $1 AND status = 'accepted'", [o.offer_id]);
    await withdrawUnpaidOffers(db, o.buyer_id);
    const item = await one(db, "SELECT title FROM order_items WHERE order_id = $1", [orderId]);
    await notify(db, o.buyer_id, "offer.lapsed", NOTIFY.offerPaymentLapsed, { title: item.title }, `/orders/${orderId}`);
  });
}

/**
 * The hosted payment page for an order awaiting payment after an accepted offer. Created on first use and
 * reused while it's valid, so the buyer can come back to it from the order page or a notification.
 */
export async function offerOrderPaymentUrl(orderId: string, buyerId: string): Promise<string> {
  const o = await tx(SYSTEM, (db) =>
    one(
      db,
      `SELECT o.id, o.status, o.reservation_expires_at, o.subtotal_cents + o.delivery_fee_cents AS total, o.currency,
              p.id AS payment_id, p.status AS payment_status, p.checkout_url, i.title
       FROM orders o JOIN payments p ON p.id = o.payment_id JOIN order_items i ON i.order_id = o.id
       WHERE o.id = $1 AND o.buyer_id = $2 AND o.offer_id IS NOT NULL`,
      [orderId, buyerId],
    ),
  );
  if (!o) throw notFound();
  if (o.status !== "pending_payment" || o.payment_status !== "created" || new Date(o.reservation_expires_at) <= new Date())
    throw conflict("This order can't be paid anymore.");
  if (o.checkout_url && o.checkout_url !== CREATING) return o.checkout_url;
  const payer = await tx(SYSTEM, (db) => payerOf(db, buyerId));
  // Exactly one payment page per payment: a second page could be paid without us knowing its reference.
  const claimed = await tx(SYSTEM, (db) =>
    one(
      db,
      // A claim left behind by a crashed request frees itself after two minutes.
      `UPDATE payments SET checkout_url = $2, updated_at = now()
       WHERE id = $1 AND (checkout_url IS NULL OR (checkout_url = $2 AND updated_at < now() - interval '2 minutes')) RETURNING id`,
      [o.payment_id, CREATING],
    ),
  );
  if (!claimed) throw conflict("The payment page is being prepared. Try again in a moment.");
  try {
    const session = await payments.createCheckout({
      paymentId: o.payment_id,
      amountCents: o.total,
      currency: o.currency,
      captureMethod: "automatic",
      description: o.title,
      returnUrl: `/orders/${orderId}`,
      expiresAt: new Date(o.reservation_expires_at),
      customer: payer,
    });
    await tx(SYSTEM, (db) => db.query("UPDATE payments SET provider_ref = $2, checkout_url = $3, updated_at = now() WHERE id = $1", [o.payment_id, session.ref, session.checkoutUrl]));
    return session.checkoutUrl;
  } catch (err) {
    await tx(SYSTEM, (db) => db.query("UPDATE payments SET checkout_url = NULL WHERE id = $1 AND checkout_url = $2", [o.payment_id, CREATING]));
    log.error({ err: (err as Error).message, orderId }, "payment page creation failed");
    throw new AppError(502, "payment_unavailable", "Payments are unavailable right now. Nothing was charged; try again shortly.");
  }
}
const CREATING = "creating";

export const reservationMinutes = () => config.CHECKOUT_RESERVATION_MINUTES;
