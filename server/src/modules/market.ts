import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { payments } from "../adapters/payments/index.js";
import { sandboxGetPayment, sandboxPageAction } from "../adapters/payments/sandbox.js";
import { publicMediaUrl } from "../adapters/storage/index.js";
import { config } from "../config.js";
import { audit } from "../lib/audit.js";
import { sha256 } from "../lib/crypto.js";
import { SYSTEM, many, one, tx, type Db } from "../lib/db.js";
import { AppError, badRequest, conflict, forbidden, notFound } from "../lib/errors.js";
import { NOTIFY, formatMoney, moneyVar, notify } from "../lib/i18n.js";
import { enqueue } from "../lib/jobs.js";
import { log } from "../lib/logger.js";
import { getFees, platformFee } from "../lib/money.js";
import { rateLimit } from "../lib/ratelimit.js";
import { actorOf, idParam, localeOf, noStore, parse, requireUser } from "../http.js";
import { NOT_LAPSED_BUYER, acceptOffer, applyPaymentEvent, cancelCheckout, eligibleOffers, offerOrderPaymentUrl, payerOf, requestRefund, reserveStock, settleIfPaid } from "./commerce.js";
import { CONDITIONS } from "./listing-rules.js";
import { CARRIERS, CARRIER_KEYS, trackingUrl, type Carrier } from "../lib/carriers.js";

const cartSchema = z.object({
  items: z
    .array(z.object({ listingId: z.uuid(), quantity: z.number().int().min(1).max(10_000), fulfillment: z.enum(["pickup", "delivery"]) }))
    .min(1)
    .max(50),
  deliveryAddress: z.string().trim().max(300).optional(),
});
type Cart = z.infer<typeof cartSchema>;

/**
 * Prices a cart from the database (never from the client). One order per seller; delivery fee
 * once per listing line; platform fee on the item subtotal.
 */
async function priceCart(db: Db, buyerId: string, cart: Cart, lock: boolean) {
  const ids = [...new Set(cart.items.map((i) => i.listingId))].sort();
  if (ids.length !== cart.items.length) throw badRequest("Each listing can appear only once in the cart.");
  const rows = await many(db, `SELECT * FROM listings WHERE id = ANY($1) ORDER BY id ${lock ? "FOR UPDATE" : ""}`, [ids]);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const fees = await getFees(db);
  const problems: { listingId: string; problem: string; available?: number }[] = [];
  const sellers = new Map<string, { sellerId: string; lines: any[]; subtotal: number; delivery: number }>();
  type Line = { listing: any; quantity: number; fulfillment: "pickup" | "delivery"; deliveryFee: number; lineTotal: number };
  for (const it of cart.items) {
    const l = byId.get(it.listingId);
    if (!l || l.status === "removed" || l.status === "draft" || l.status === "paused") {
      problems.push({ listingId: it.listingId, problem: "unavailable" });
      continue;
    }
    if (l.seller_id === buyerId) {
      problems.push({ listingId: it.listingId, problem: "own_listing" });
      continue;
    }
    if (l.quantity_available < it.quantity) {
      problems.push({ listingId: it.listingId, problem: "not_enough_stock", available: l.quantity_available });
      continue;
    }
    if (it.fulfillment === "delivery" ? !l.delivery_available : !l.pickup_available) {
      problems.push({ listingId: it.listingId, problem: "fulfillment_unavailable" });
      continue;
    }
    const s = sellers.get(l.seller_id) ?? { sellerId: l.seller_id, lines: [] as Line[], subtotal: 0, delivery: 0 };
    const deliveryFee = it.fulfillment === "delivery" ? l.delivery_fee_cents : 0;
    s.lines.push({ listing: l, quantity: it.quantity, fulfillment: it.fulfillment, deliveryFee, lineTotal: l.price_cents * it.quantity });
    s.subtotal += l.price_cents * it.quantity;
    s.delivery += deliveryFee;
    sellers.set(l.seller_id, s);
  }
  const groups = [...sellers.values()].map((s) => {
    const units = s.lines.reduce((n, x) => n + x.quantity, 0);
    const fee = platformFee(s.subtotal, fees, units);
    return { ...s, platformFee: fee, net: s.subtotal + s.delivery - fee, total: s.subtotal + s.delivery };
  });
  const currency = rows[0]?.currency ?? config.CURRENCY;
  if (rows.some((r) => r.currency !== currency)) throw badRequest("All items must be in the same currency.");
  return {
    problems,
    groups,
    currency,
    totalCents: groups.reduce((n, g) => n + g.total, 0),
    summary: {
      currency,
      totalCents: groups.reduce((n, g) => n + g.total, 0),
      fulfillments: groups.map((g) => ({
        sellerId: g.sellerId,
        subtotalCents: g.subtotal,
        deliveryFeeCents: g.delivery,
        totalCents: g.total,
        items: g.lines.map((x) => ({
          listingId: x.listing.id,
          title: x.listing.title,
          quantity: x.quantity,
          unitPriceCents: x.listing.price_cents,
          fulfillment: x.fulfillment,
          deliveryFeeCents: x.deliveryFee,
          deliveryDays: x.listing.delivery_days,
          city: x.listing.city,
        })),
      })),
    },
  };
}

export async function marketRoutes(app: FastifyInstance) {
  // ---- Checkout -----------------------------------------------------------
  app.post("/api/checkout/quote", async (req, reply) => {
    noStore(reply);
    const u = requireUser(req);
    const cart = parse(cartSchema, req.body);
    return tx(actorOf(req), async (db) => {
      const priced = await priceCart(db, u.id, cart, false);
      const sellers = await many(db, "SELECT id, display_name FROM public_profiles WHERE id = ANY($1)", [priced.groups.map((g) => g.sellerId)]);
      const names = new Map(sellers.map((s) => [s.id, s.display_name]));
      return {
        ...priced.summary,
        fulfillments: priced.summary.fulfillments.map((f) => ({ ...f, sellerName: names.get(f.sellerId) })),
        problems: priced.problems,
        sandbox: payments.isSandbox,
      };
    });
  });

  app.post("/api/checkout", async (req, reply) => {
    noStore(reply);
    const u = requireUser(req);
    const key = String(req.headers["idempotency-key"] ?? "");
    if (!/^[\w-]{8,100}$/.test(key)) throw badRequest("Missing Idempotency-Key header.");
    const cart = parse(cartSchema, req.body);
    if (cart.items.some((i) => i.fulfillment === "delivery") && !cart.deliveryAddress) throw badRequest("Add a delivery address.");
    const requestHash = sha256(JSON.stringify({ items: [...cart.items].sort((a, b) => a.listingId.localeCompare(b.listingId)), a: cart.deliveryAddress ?? "" }));

    const existing = async () => {
      const c = await tx(actorOf(req), (db) =>
        one(db, "SELECT c.*, p.checkout_url FROM checkouts c LEFT JOIN payments p ON p.id = c.payment_id WHERE c.buyer_id = $1 AND c.idempotency_key = $2", [u.id, key]),
      );
      if (!c) return null;
      if (c.request_hash !== requestHash) throw conflict("This checkout key was already used for a different cart.");
      if (c.status === "pending_payment" && !c.checkout_url) throw new AppError(409, "in_progress", "This checkout is still being prepared. Try again in a moment.");
      return { checkoutId: c.id, status: c.status, paymentUrl: c.status === "pending_payment" ? c.checkout_url : null, totalCents: c.total_cents, currency: c.currency, replayed: true };
    };
    const prior = await existing();
    if (prior) return prior;

    await rateLimit([{ key: `checkout:${u.id}:1h`, max: 30, windowSec: 3600 }], "Too many checkout attempts. Try again later.");
    // Before anything is reserved: some providers can't take a payment without the payer's mobile.
    const payer = await tx(SYSTEM, (db) => payerOf(db, u.id));

    // Phase 1: reserve stock and create the orders, atomically (as the platform, after the
    // buyer has been authenticated; orders span other users' listings).
    let created: { checkoutId: string; paymentId: string; total: number; currency: string; expiresAt: Date };
    try {
      created = await tx(SYSTEM, async (db) => {
        const priced = await priceCart(db, u.id, cart, true);
        if (priced.problems.length) throw new AppError(409, "cart_problems", "Some items can't be bought as requested.", { problems: priced.problems });
        const expiresAt = new Date(Date.now() + config.CHECKOUT_RESERVATION_MINUTES * 60_000);
        const pay = await one(
          db,
          `INSERT INTO payments (provider, payer_id, purpose, capture_method, amount_cents, currency) VALUES ($1, $2, 'checkout', 'automatic', $3, $4) RETURNING id`,
          [payments.name, u.id, priced.totalCents, priced.currency],
        );
        const c = await one(
          db,
          `INSERT INTO checkouts (buyer_id, idempotency_key, request_hash, total_cents, currency, payment_id, delivery_address, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
          [u.id, key, requestHash, priced.totalCents, priced.currency, pay.id, cart.deliveryAddress ?? null, expiresAt],
        );
        for (const g of priced.groups) {
          for (const line of g.lines) {
            if (!(await reserveStock(db, line.listing.id, line.quantity)))
              throw new AppError(409, "cart_problems", "Some items can't be bought as requested.", {
                problems: [{ listingId: line.listing.id, problem: "not_enough_stock" }],
              });
          }
          const fulfillment = g.lines.some((x) => x.fulfillment === "delivery") ? "delivery" : "pickup";
          const o = await one(
            db,
            `INSERT INTO orders (checkout_id, payment_id, buyer_id, seller_id, fulfillment, delivery_address, subtotal_cents, delivery_fee_cents,
               platform_fee_cents, seller_net_cents, currency, reservation_expires_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
            [c.id, pay.id, u.id, g.sellerId, fulfillment, fulfillment === "delivery" ? cart.deliveryAddress : null, g.subtotal, g.delivery, g.platformFee, g.net, priced.currency, expiresAt],
          );
          for (const line of g.lines)
            await db.query("INSERT INTO order_items (order_id, listing_id, title, quantity, unit_price_cents) VALUES ($1, $2, $3, $4, $5)", [
              o.id, line.listing.id, line.listing.title, line.quantity, line.listing.price_cents,
            ]);
        }
        await enqueue(db, "checkout.expire", { checkoutId: c.id }, { runAt: expiresAt });
        await audit(db, { actorId: u.id, actorType: "user", action: "checkout.created", targetType: "checkout", targetId: c.id, details: { totalCents: priced.totalCents }, ip: req.ip, requestId: req.id });
        return { checkoutId: c.id, paymentId: pay.id, total: priced.totalCents, currency: priced.currency, expiresAt };
      });
    } catch (err: any) {
      if (err?.code === "23505") {
        const again = await existing();
        if (again) return again;
      }
      throw err;
    }

    // Phase 2: hosted payment session (outside any transaction).
    try {
      const session = await payments.createCheckout({
        paymentId: created.paymentId,
        amountCents: created.total,
        currency: created.currency,
        captureMethod: "automatic",
        description: `Walashy order ${created.checkoutId.slice(0, 8)}`,
        returnUrl: `/checkout/${created.checkoutId}`,
        expiresAt: created.expiresAt,
        customer: payer,
      });
      await tx(SYSTEM, (db) => db.query("UPDATE payments SET provider_ref = $2, checkout_url = $3 WHERE id = $1", [created.paymentId, session.ref, session.checkoutUrl]));
      return { checkoutId: created.checkoutId, status: "pending_payment", paymentUrl: session.checkoutUrl, totalCents: created.total, currency: created.currency, expiresAt: created.expiresAt };
    } catch (err) {
      log.error({ err: (err as Error).message }, "payment session creation failed");
      await cancelCheckout(created.checkoutId, "payment_session_failed");
      throw new AppError(502, "payment_unavailable", "Payments are unavailable right now. Nothing was charged; try again shortly.");
    }
  });

  app.get("/api/checkouts/:id", async (req, reply) => {
    noStore(reply);
    const u = requireUser(req);
    const { id } = parse(idParam, req.params);
    await settleOnReturn(
      "SELECT p.provider_ref FROM checkouts c JOIN payments p ON p.id = c.payment_id WHERE c.id = $1 AND c.buyer_id = $2 AND c.status = 'pending_payment' AND p.status = 'created'",
      [id, u.id],
    );
    return tx(actorOf(req), async (db) => {
      const c = await one(db, "SELECT c.*, p.status AS payment_status, p.checkout_url FROM checkouts c JOIN payments p ON p.id = c.payment_id WHERE c.id = $1 AND c.buyer_id = $2", [id, u.id]);
      if (!c) throw notFound();
      const orders = await many(db, "SELECT id, status, seller_id, subtotal_cents, delivery_fee_cents FROM orders WHERE checkout_id = $1", [id]);
      return {
        id: c.id,
        status: c.status,
        paymentStatus: c.payment_status,
        paymentUrl: c.status === "pending_payment" ? c.checkout_url : null,
        totalCents: c.total_cents,
        currency: c.currency,
        expiresAt: c.expires_at,
        orders: orders.map((o) => ({ id: o.id, status: o.status, totalCents: o.subtotal_cents + o.delivery_fee_cents })),
      };
    });
  });

  app.post("/api/checkouts/:id/cancel", async (req) => {
    const u = requireUser(req);
    const { id } = parse(idParam, req.params);
    const c = await tx(actorOf(req), (db) => one(db, "SELECT id FROM checkouts WHERE id = $1 AND buyer_id = $2 AND status = 'pending_payment'", [id, u.id]));
    if (!c) throw notFound();
    await cancelCheckout(id, "cancelled_by_buyer");
    return { ok: true };
  });

  // ---- Offers (bids) --------------------------------------------------------
  app.post("/api/offers", async (req, reply) => {
    noStore(reply);
    const u = requireUser(req);
    const body = parse(
      z
        .object({
          productId: z.uuid().optional(),
          listingId: z.uuid().optional(),
          minCondition: z.enum(CONDITIONS),
          quantity: z.number().int().min(1).max(100),
          unitPriceCents: z.number().int().min(100).max(100_000_000),
          deliveryMode: z.enum(["pickup", "delivery", "either"]),
          city: z.string().trim().max(60).default(""),
          maxDeliveryFeeCents: z.number().int().min(0).max(100_000).default(0),
          expiresInHours: z.number().int().min(1).max(168),
        })
        .refine((b) => b.productId || b.listingId, "Choose what the offer is for."),
      req.body,
    );
    if (body.deliveryMode === "pickup" && !body.city) throw badRequest("Add the city where you can pick up.");
    await rateLimit([{ key: `offer:${u.id}:1h`, max: 20, windowSec: 3600 }], "Too many offers in a short time. Try again later.");
    // Without a card hold (Paylink) the offer goes live unpaid and the buyer pays once a seller accepts,
    // so check now that they'll be able to pay then.
    const hold = payments.features.hold;
    if (!hold) await tx(SYSTEM, (db) => payerOf(db, u.id));
    const created = await tx(SYSTEM, async (db) => {
      let productId = body.productId;
      if (body.listingId) {
        const l = await one(db, "SELECT product_id, seller_id, status, currency FROM listings WHERE id = $1", [body.listingId]);
        if (!l || !["active", "sold_out"].includes(l.status)) throw notFound("This listing isn't available.");
        if (l.seller_id === u.id) throw badRequest("You can't make an offer on your own listing.");
        productId = l.product_id;
      }
      const product = await one(db, "SELECT id, brand, model, storage_gb FROM products WHERE id = $1", [productId]);
      if (!product) throw notFound("Product not found.");
      const amount = body.unitPriceCents * body.quantity + (body.deliveryMode === "pickup" ? 0 : body.maxDeliveryFeeCents);
      const expiresAt = new Date(Date.now() + body.expiresInHours * 3_600_000);
      if (!hold) {
        await payLaterGuards(db, u.id, product.id, body.listingId, body.unitPriceCents);
        const o = await one(
          db,
          `INSERT INTO offers (buyer_id, product_id, listing_id, min_condition, quantity, unit_price_cents, currency, delivery_mode, city, max_delivery_fee_cents, status, authorized_at, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'active', now(), $11) RETURNING id`,
          [u.id, product.id, body.listingId ?? null, body.minCondition, body.quantity, body.unitPriceCents, config.CURRENCY, body.deliveryMode, body.city, body.maxDeliveryFeeCents, expiresAt],
        );
        await enqueue(db, "offers.match", { productId: product.id, offerId: o.id });
        await enqueue(db, "offers.expire", { offerId: o.id }, { runAt: expiresAt });
        await audit(db, { actorId: u.id, actorType: "user", action: "offer.created", targetType: "offer", targetId: o.id, details: { unitPriceCents: body.unitPriceCents, quantity: body.quantity, payLater: true }, ip: req.ip, requestId: req.id });
        return { offerId: o.id, paymentId: null, amount, expiresAt, name: [product.brand, product.model].join(" ") };
      }
      const pay = await one(
        db,
        `INSERT INTO payments (provider, payer_id, purpose, capture_method, amount_cents, currency) VALUES ($1, $2, 'offer', 'manual', $3, $4) RETURNING id`,
        [payments.name, u.id, amount, config.CURRENCY],
      );
      const o = await one(
        db,
        `INSERT INTO offers (buyer_id, product_id, listing_id, min_condition, quantity, unit_price_cents, currency, delivery_mode, city, max_delivery_fee_cents, payment_id, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
        [u.id, product.id, body.listingId ?? null, body.minCondition, body.quantity, body.unitPriceCents, config.CURRENCY, body.deliveryMode, body.city, body.maxDeliveryFeeCents, pay.id, expiresAt],
      );
      await audit(db, { actorId: u.id, actorType: "user", action: "offer.created", targetType: "offer", targetId: o.id, details: { unitPriceCents: body.unitPriceCents, quantity: body.quantity }, ip: req.ip, requestId: req.id });
      return { offerId: o.id, paymentId: pay.id as string | null, amount, expiresAt, name: [product.brand, product.model].join(" ") };
    });
    if (!created.paymentId) return { offerId: created.offerId, authorizeUrl: null, authorizeAmountCents: 0, payLater: true, currency: config.CURRENCY };
    try {
      const session = await payments.createCheckout({
        paymentId: created.paymentId,
        amountCents: created.amount,
        currency: config.CURRENCY,
        captureMethod: "manual",
        description: `Offer for ${created.name}`,
        returnUrl: `/offers?created=${created.offerId}`,
        expiresAt: new Date(Math.min(created.expiresAt.getTime(), Date.now() + 3_600_000)),
      });
      await tx(SYSTEM, (db) => db.query("UPDATE payments SET provider_ref = $2, checkout_url = $3 WHERE id = $1", [created.paymentId, session.ref, session.checkoutUrl]));
      return { offerId: created.offerId, authorizeUrl: session.checkoutUrl, authorizeAmountCents: created.amount, currency: config.CURRENCY };
    } catch {
      await tx(SYSTEM, async (db) => {
        await db.query("UPDATE offers SET status = 'failed' WHERE id = $1", [created.offerId]);
        await db.query("UPDATE payments SET status = 'failed' WHERE id = $1", [created.paymentId]);
      });
      throw new AppError(502, "payment_unavailable", "Payments are unavailable right now. Your offer wasn't placed.");
    }
  });

  app.get("/api/offers/mine", async (req, reply) => {
    noStore(reply);
    const u = requireUser(req);
    const rows = await tx(actorOf(req), (db) =>
      many(
        db,
        `SELECT o.*, p.brand, p.model, p.storage_gb, pay.amount_cents AS authorized_cents, pay.checkout_url, pay.status AS payment_status,
           (SELECT id FROM orders WHERE offer_id = o.id) AS order_id
         FROM offers o JOIN products p ON p.id = o.product_id LEFT JOIN payments pay ON pay.id = o.payment_id
         WHERE o.buyer_id = $1 ORDER BY o.created_at DESC LIMIT 100`,
        [u.id],
      ),
    );
    return {
      offers: rows.map((o) => ({
        id: o.id,
        product: [o.brand, o.model, o.storage_gb ? `${o.storage_gb} GB` : null].filter(Boolean).join(" "),
        productId: o.product_id,
        status: o.status,
        quantity: o.quantity,
        unitPriceCents: o.unit_price_cents,
        currency: o.currency,
        minCondition: o.min_condition,
        deliveryMode: o.delivery_mode,
        city: o.city,
        maxDeliveryFeeCents: o.max_delivery_fee_cents,
        expiresAt: o.expires_at,
        authorizedCents: o.authorized_cents,
        paymentStatus: o.payment_status,
        authorizeUrl: o.status === "pending_authorization" ? o.checkout_url : null,
        orderId: o.order_id,
      })),
    };
  });

  app.post("/api/offers/:id/cancel", async (req) => {
    const u = requireUser(req);
    const { id } = parse(idParam, req.params);
    const ref = await tx(actorOf(req), async (db) => {
      const o = await one(
        db,
        `UPDATE offers SET status = 'cancelled', updated_at = now() WHERE id = $1 AND buyer_id = $2 AND status IN ('pending_authorization', 'active')
         RETURNING payment_id`,
        [id, u.id],
      );
      if (!o) throw conflict("This offer can't be withdrawn now.");
      const p = await one(db, "SELECT provider_ref FROM payments WHERE id = $1", [o.payment_id]);
      await audit(db, { actorId: u.id, actorType: "user", action: "offer.cancelled", targetType: "offer", targetId: id, ip: req.ip, requestId: req.id });
      return p?.provider_ref;
    });
    if (ref) await payments.cancel(ref).catch(() => {});
    return { ok: true };
  });

  // Seller: best matching offers with net proceeds, and "Sell now".
  app.get("/api/listings/:id/offers", async (req, reply) => {
    noStore(reply);
    const u = requireUser(req);
    const { id } = parse(idParam, req.params);
    const owned = await tx(actorOf(req), (db) => one(db, "SELECT id FROM listings WHERE id = $1 AND seller_id = $2", [id, u.id]));
    if (!owned) throw notFound();
    const res = await tx(SYSTEM, (db) => eligibleOffers(db, id));
    return { listingId: id, priceCents: res.listing.price_cents, currency: res.listing.currency, fees: res.fees, best: res.quotes[0] ?? null, offers: res.quotes };
  });

  app.post("/api/listings/:id/sell-now", async (req, reply) => {
    noStore(reply);
    const u = requireUser(req);
    const { id } = parse(idParam, req.params);
    const body = parse(
      z.object({ offerId: z.uuid(), expectedUnitPriceCents: z.number().int(), confirm: z.literal(true, { error: "Confirm the sale to continue." }) }),
      req.body,
    );
    await rateLimit([{ key: `sellnow:${u.id}:1m`, max: 10, windowSec: 60 }]);
    return acceptOffer({ listingId: id, offerId: body.offerId, sellerId: u.id, by: "seller", expectedUnitPriceCents: body.expectedUnitPriceCents, ip: req.ip, requestId: req.id });
  });

  // ---- Orders ---------------------------------------------------------------
  app.get("/api/orders", async (req, reply) => {
    noStore(reply);
    const u = requireUser(req);
    const { role } = parse(z.object({ role: z.enum(["buyer", "seller"]).default("buyer") }), req.query);
    const rows = await tx(actorOf(req), (db) =>
      many(
        db,
        `SELECT o.*, coalesce(other.display_name, '—') AS other_name,
           (SELECT json_agg(json_build_object('id', i.id, 'listingId', i.listing_id, 'title', i.title, 'quantity', i.quantity, 'unitPriceCents', i.unit_price_cents,
              'coverId', (SELECT m.id FROM media m WHERE m.listing_id = i.listing_id AND m.kind = 'photo' AND m.is_public ORDER BY m.position LIMIT 1)))
            FROM order_items i WHERE i.order_id = o.id) AS items
         FROM orders o LEFT JOIN public_profiles other ON other.id = CASE WHEN $2 = 'buyer' THEN o.seller_id ELSE o.buyer_id END
         WHERE ${role === "buyer" ? "o.buyer_id" : "o.seller_id"} = $1 AND NOT (o.status = 'cancelled' AND o.paid_at IS NULL AND o.created_at < now() - interval '2 days')
         ORDER BY o.created_at DESC LIMIT 100`,
        [u.id, role],
      ),
    );
    return { orders: rows.map((o) => orderView(o, role)) };
  });

  app.get("/api/orders/:id", async (req, reply) => {
    noStore(reply);
    const u = requireUser(req);
    const { id } = parse(idParam, req.params);
    await settleOnReturn(
      "SELECT p.provider_ref FROM orders o JOIN payments p ON p.id = o.payment_id WHERE o.id = $1 AND o.buyer_id = $2 AND o.status = 'pending_payment' AND p.status = 'created'",
      [id, u.id],
    );
    return tx(actorOf(req), async (db) => {
      const o = await one(db, "SELECT * FROM orders WHERE id = $1 AND (buyer_id = $2 OR seller_id = $2)", [id, u.id]);
      if (!o) throw notFound();
      const role = o.buyer_id === u.id ? "buyer" : "seller";
      const other = await one(db, "SELECT display_name FROM public_profiles WHERE id = $1", [role === "buyer" ? o.seller_id : o.buyer_id]);
      const items = await many(
        db,
        `SELECT i.id, i.listing_id AS "listingId", i.title, i.quantity, i.unit_price_cents AS "unitPriceCents",
           (SELECT m.id FROM media m WHERE m.listing_id = i.listing_id AND m.kind = 'photo' AND m.is_public ORDER BY m.position LIMIT 1) AS "coverId",
           (SELECT json_build_object('rating', r.rating, 'body', r.body) FROM reviews r WHERE r.order_item_id = i.id) AS review,
           (SELECT l.imei_last4 FROM listings l WHERE l.id = i.listing_id) AS "imeiLast4"
         FROM order_items i WHERE i.order_id = $1`,
        [id],
      );
      const conv = await one(
        db,
        "SELECT c.id FROM conversations c WHERE c.buyer_id = $1 AND c.seller_id = $2 AND c.listing_id = ANY($3) LIMIT 1",
        [o.buyer_id, o.seller_id, items.map((i) => i.listingId)],
      );
      const payout = role === "seller" ? await one(db, "SELECT status, amount_cents, available_at FROM payouts WHERE order_id = $1", [id]) : null;
      const issue = await one(db, "SELECT id, ref_no FROM support_tickets WHERE order_id = $1 AND status = 'open'", [id]);
      const shipBy = await shipDeadline(db, o);
      return {
        ...orderView({ ...o, other_name: other?.display_name, items }, role),
        conversationId: conv?.id ?? null,
        payout,
        openIssue: issue ? { id: issue.id, refNo: Number(issue.ref_no) } : null,
        shipBy,
        // Not sent in time: the buyer may cancel for a full refund.
        canCancelLate: role === "buyer" && o.status === "paid" && !!shipBy && new Date(shipBy).getTime() + config.SHIP_GRACE_DAYS * 86_400_000 < Date.now(),
        autoCompleteAt: ["shipped", "ready_for_pickup"].includes(o.status) && o.shipped_at && !issue
          ? new Date(new Date(o.shipped_at).getTime() + config.ORDER_AUTO_COMPLETE_DAYS * 86_400_000).toISOString()
          : null,
        // Problems can still be reported for a few days after an order completes.
        canReport: role === "buyer" && !issue && (["paid", "shipped", "ready_for_pickup"].includes(o.status)
          || (o.status === "completed" && new Date(o.completed_at).getTime() > Date.now() - 3 * 86_400_000)),
      };
    });
  });

  // Accepted offer awaiting payment (providers without a card hold): the hosted payment page for it.
  app.post("/api/orders/:id/pay", async (req, reply) => {
    noStore(reply);
    const u = requireUser(req);
    const { id } = parse(idParam, req.params);
    await rateLimit([{ key: `orderpay:${u.id}:10m`, max: 20, windowSec: 600 }]);
    return { paymentUrl: await offerOrderPaymentUrl(id, u.id) };
  });

  app.post("/api/orders/:id/fulfil", async (req) => {
    const u = requireUser(req);
    const { id } = parse(idParam, req.params);
    const body = parse(fulfilBody, req.body);
    return tx(actorOf(req), async (db) => {
      const o = await one(db, "SELECT * FROM orders WHERE id = $1 AND seller_id = $2 FOR UPDATE", [id, u.id]);
      if (!o) throw notFound();
      if (o.status !== "paid") throw conflict("Only paid orders can be marked as sent or ready.");
      const status = o.fulfillment === "delivery" ? "shipped" : "ready_for_pickup";
      await db.query("UPDATE orders SET status = $2, tracking_note = $3, shipped_at = now(), carrier = $4, tracking_number = $5 WHERE id = $1", [
        id, status, body.trackingNote || null, body.carrier ?? null, body.trackingNumber ?? null,
      ]);
      const first = await one(db, "SELECT title FROM order_items WHERE order_id = $1 LIMIT 1", [id]);
      await notify(db, o.buyer_id, `order.${status}`, status === "shipped" ? NOTIFY.shipped : NOTIFY.readyForPickup, { title: first.title, note: body.trackingNote }, `/orders/${id}`);
      return { ok: true, status };
    });
  });

  // The seller didn't send the order within the listing's dispatch time (plus a grace period): the buyer may cancel
  // it for a full refund, and the stock goes back on sale.
  app.post("/api/orders/:id/cancel-late", async (req) => {
    const u = requireUser(req);
    const { id } = parse(idParam, req.params);
    const r = await tx(SYSTEM, async (db) => {
      const o = await one(db, "SELECT o.*, p.provider_ref FROM orders o JOIN payments p ON p.id = o.payment_id WHERE o.id = $1 AND o.buyer_id = $2 FOR UPDATE OF o", [id, u.id]);
      if (!o) throw notFound();
      const shipBy = await shipDeadline(db, o);
      if (o.status !== "paid" || !shipBy || new Date(shipBy).getTime() + config.SHIP_GRACE_DAYS * 86_400_000 > Date.now())
        throw conflict("This order can't be cancelled now. If it hasn't arrived, report a problem instead.");
      await db.query("UPDATE orders SET status = 'cancelled', cancelled_at = now() WHERE id = $1", [id]);
      for (const it of await many(db, "SELECT listing_id, quantity FROM order_items WHERE order_id = $1", [id]))
        await db.query(
          `UPDATE listings SET quantity_available = quantity_available + $2,
             status = CASE WHEN status = 'sold_out' THEN 'active' ELSE status END, updated_at = now() WHERE id = $1`,
          [it.listing_id, it.quantity],
        );
      const amount = o.subtotal_cents + o.delivery_fee_cents;
      const refund = await one(db, "INSERT INTO refunds (payment_id, order_id, amount_cents, reason, requested_by) VALUES ($1, $2, $3, 'not_shipped_in_time', $4) RETURNING id", [
        o.payment_id, id, amount, u.id,
      ]);
      const title = (await one(db, "SELECT title FROM order_items WHERE order_id = $1 LIMIT 1", [id]))?.title ?? "";
      await notify(db, o.seller_id, "order.cancelled_late", NOTIFY.orderCancelledLate, { title }, `/orders/${id}`);
      await audit(db, { actorId: u.id, actorType: "user", action: "order.cancelled_late", targetType: "order", targetId: id, ip: req.ip, requestId: req.id });
      return { ref: o.provider_ref, amount, refundId: refund.id };
    });
    // After commit, like staff refunds: the refund webhook settles it (or staff confirm it for manual providers).
    await requestRefund(r.ref, r.amount, r.refundId);
    return { ok: true };
  });

  // Courier and tracking number can be added or corrected after sending.
  app.put("/api/orders/:id/tracking", async (req) => {
    const u = requireUser(req);
    const { id } = parse(idParam, req.params);
    const body = parse(fulfilBody.omit({ trackingNote: true }).required({ carrier: true, trackingNumber: true }), req.body);
    return tx(actorOf(req), async (db) => {
      const r = await db.query(
        "UPDATE orders SET carrier = $3, tracking_number = $4 WHERE id = $1 AND seller_id = $2 AND fulfillment = 'delivery' AND status IN ('paid', 'shipped') RETURNING buyer_id",
        [id, u.id, body.carrier, body.trackingNumber],
      );
      if (!r.rowCount) throw conflict("Tracking can be added only to delivery orders that haven't completed.");
      const title = (await one(db, "SELECT title FROM order_items WHERE order_id = $1 LIMIT 1", [id]))?.title ?? "";
      await notify(db, r.rows[0].buyer_id, "order.tracking", NOTIFY.trackingAdded, { title, carrier: CARRIERS[body.carrier!].name.en, number: body.trackingNumber! }, `/orders/${id}`);
      return { ok: true };
    });
  });

  app.post("/api/orders/:id/confirm-received", async (req) => {
    const u = requireUser(req);
    const { id } = parse(idParam, req.params);
    // Completing creates the seller's payout, which the buyer's own RLS identity may not write,
    // so it runs as the platform with the buyer-ownership check in the query itself.
    return tx(SYSTEM, async (db) => {
      const o = await one(db, "SELECT * FROM orders WHERE id = $1 AND buyer_id = $2 FOR UPDATE", [id, u.id]);
      if (!o) throw notFound();
      if (!["shipped", "ready_for_pickup", "paid"].includes(o.status)) throw conflict("This order can't be confirmed now.");
      await completeOrder(db, o);
      // Confirming receipt settles any problem the buyer reported on this order.
      const closed = await many(
        db,
        "UPDATE support_tickets SET status = 'closed', resolution = 'The buyer confirmed receipt.', resolved_by = $2, resolved_at = now() WHERE order_id = $1 AND status = 'open' RETURNING id",
        [id, u.id],
      );
      for (const t of closed) await db.query("INSERT INTO support_messages (ticket_id, author_role, body) VALUES ($1, 'system', 'The buyer confirmed receipt.')", [t.id]);
      await audit(db, { actorId: u.id, actorType: "user", action: "order.completed", targetType: "order", targetId: id, ip: req.ip, requestId: req.id });
      return { ok: true };
    });
  });

  app.post("/api/orders/:id/reorder", async (req) => {
    const u = requireUser(req);
    const { id } = parse(idParam, req.params);
    return tx(actorOf(req), async (db) => {
      const o = await one(db, "SELECT id FROM orders WHERE id = $1 AND buyer_id = $2", [id, u.id]);
      if (!o) throw notFound();
      const items = await many(
        db,
        `SELECT i.listing_id, i.quantity, i.title, l.status, l.quantity_available, l.price_cents, l.product_id, l.pickup_available, l.delivery_available
         FROM order_items i JOIN listings l ON l.id = i.listing_id WHERE i.order_id = $1`,
        [id],
      );
      return {
        items: items.map((i) => ({
          listingId: i.listing_id,
          title: i.title,
          requestedQuantity: i.quantity,
          available: i.status === "active" ? Math.min(i.quantity_available, i.quantity) : 0,
          priceCents: i.price_cents,
          productId: i.product_id,
          fulfillment: i.pickup_available ? "pickup" : "delivery",
        })),
      };
    });
  });

  app.post("/api/orders/:id/reviews", async (req) => {
    const u = requireUser(req);
    const { id } = parse(idParam, req.params);
    const body = parse(z.object({ orderItemId: z.uuid(), rating: z.number().int().min(1).max(5), body: z.string().trim().max(1000).default("") }), req.body);
    await rateLimit([{ key: `review:${u.id}:1h`, max: 20, windowSec: 3600 }]);
    return tx(actorOf(req), async (db) => {
      // Verified purchase: the buyer of a completed order, once per item.
      const it = await one(
        db,
        `SELECT i.id, i.listing_id, o.seller_id FROM order_items i JOIN orders o ON o.id = i.order_id
         WHERE i.id = $1 AND o.id = $2 AND o.buyer_id = $3 AND o.status = 'completed'`,
        [body.orderItemId, id, u.id],
      );
      if (!it) throw forbidden("You can review items from completed orders only.");
      const r = await db.query(
        "INSERT INTO reviews (order_item_id, buyer_id, seller_id, listing_id, rating, body) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (order_item_id) DO NOTHING",
        [it.id, u.id, it.seller_id, it.listing_id, body.rating, body.body],
      );
      if (!r.rowCount) throw conflict("You've already reviewed this item.");
      return { ok: true };
    });
  });

  // ---- Payment webhooks and the sandbox hosted page ------------------------
  app.post("/api/webhooks/payments/:provider", { config: { rawBody: true } }, async (req, reply) => {
    const { provider } = parse(z.object({ provider: z.string().max(20) }), req.params);
    if (provider !== payments.name) throw notFound();
    let event;
    try {
      event = await payments.verifyWebhook(req.rawBody ?? "", req.headers);
    } catch (err) {
      log.warn({ err: (err as Error).message }, "rejected webhook");
      return reply.code(400).send({ error: { code: "bad_signature", message: "Invalid signature." } });
    }
    const r = await applyPaymentEvent(event);
    return { received: true, duplicate: r.duplicate };
  });

  if (payments.isSandbox) {
    app.get("/sandbox/pay/:ref", async (req, reply) => {
      const { ref } = parse(z.object({ ref: z.string().regex(/^sbx_[\w-]+$/) }), req.params);
      const p = await sandboxGetPayment(ref);
      if (!p) throw notFound();
      const ar = localeOf(req) === "ar";
      reply.header("Content-Type", "text/html; charset=utf-8").header("Cache-Control", "no-store");
      // This development-only page carries its styles inline, so it gets its own policy.
      reply.header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
      return sandboxPage(p, ar);
    });
    app.post("/sandbox/pay/:ref", async (req, reply) => {
      const { ref } = parse(z.object({ ref: z.string().regex(/^sbx_[\w-]+$/) }), req.params);
      const { action } = parse(z.object({ action: z.enum(["approve", "approve_fail_capture", "decline", "cancel"]) }), req.body);
      const r = await sandboxPageAction(ref, action);
      const p = await sandboxGetPayment(ref);
      return reply.redirect(r.returnUrl ?? p?.return_url ?? "/");
    });
  }
}

/**
 * Pay-later offers (providers without a card hold) cost nothing to place, and a seller's stock is reserved once one is
 * accepted, so they're kept honest: a few open at a time, at a believable price, and none for a while after letting an
 * accepted offer lapse unpaid.
 */
const MAX_OPEN_UNPAID_OFFERS = 3;
const OFFER_PRICE_CAP_PCT = 150;
async function payLaterGuards(db: Db, buyerId: string, productId: string, listingId: string | undefined, unitPriceCents: number) {
  const lapsed = await one(db, `SELECT NOT ${NOT_LAPSED_BUYER} AS lapsed FROM (SELECT $1::uuid AS buyer_id) o`, [buyerId]);
  if (lapsed.lapsed)
    throw forbidden("An offer you won wasn't paid in time, so you can't make new offers for a few days. You can still buy at the listed price.");
  const open = await one(db, "SELECT count(*)::int AS n FROM offers WHERE buyer_id = $1 AND status = 'active' AND payment_id IS NULL AND expires_at > now()", [buyerId]);
  if (open.n >= MAX_OPEN_UNPAID_OFFERS)
    throw conflict("You have too many offers waiting for a seller. Withdraw one or wait until one is accepted or expires.");
  // The reference price: the new price, or the dearest listing of this phone (or the one the offer is for).
  const ref = await one(
    db,
    `SELECT greatest(
       coalesce((SELECT new_price_cents FROM products WHERE id = $1), 0),
       coalesce((SELECT max(price_cents) FROM listings WHERE product_id = $1 AND status IN ('active', 'sold_out')), 0),
       coalesce((SELECT price_cents FROM listings WHERE id = $2), 0)) AS cents`,
    [productId, listingId ?? null],
  );
  const cap = Math.floor((ref.cents * OFFER_PRICE_CAP_PCT) / 100 / 100) * 100;
  if (cap > 0 && unitPriceCents > cap) throw badRequest(`An offer can be at most ${cap / 100} ${config.CURRENCY} per unit for this phone.`);
}

const fulfilBody = z.object({
  trackingNote: z.string().trim().max(300).default(""),
  carrier: z.enum(CARRIER_KEYS as [Carrier, ...Carrier[]]).nullable().optional(),
  trackingNumber: z
    .string()
    .trim()
    .transform((v) => v.replace(/\s+/g, ""))
    .pipe(z.string().regex(/^[A-Za-z0-9-]{4,40}$/, { error: "Check the tracking number: letters and digits only." }))
    .nullable()
    .optional(),
});

/** When the seller had to send or prepare the order by: paid time plus the longest dispatch time among its listings. */
async function shipDeadline(db: Db, o: any): Promise<string | null> {
  if (!o.paid_at) return null;
  const r = await one(db, "SELECT coalesce(max(l.delivery_days), 3)::int AS days FROM order_items i JOIN listings l ON l.id = i.listing_id WHERE i.order_id = $1", [o.id]);
  return new Date(new Date(o.paid_at).getTime() + Math.max(1, r.days) * 86_400_000).toISOString();
}

export async function completeOrder(db: Db, o: any) {
  await db.query("UPDATE orders SET status = 'completed', completed_at = now() WHERE id = $1", [o.id]);
  const availableAt = new Date(Date.now() + config.PAYOUT_HOLD_DAYS * 86_400_000);
  await db.query(
    `INSERT INTO payouts (seller_id, order_id, amount_cents, currency, available_at) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (order_id) DO NOTHING`,
    [o.seller_id, o.id, o.seller_net_cents, o.currency, availableAt],
  );
  await enqueue(db, "payouts.process", {}, { runAt: availableAt });
  await notify(db, o.seller_id, "order.completed", NOTIFY.completed, { amount: moneyVar(o.seller_net_cents, o.currency) }, `/orders/${o.id}`);
}

/**
 * Buyers land back on the checkout or order page straight from the payment page, often before the provider's
 * webhook. If the payment is still open here, ask the provider (at most every few seconds per payment).
 */
const lastAsked = new Map<string, number>();
async function settleOnReturn(sql: string, params: unknown[]) {
  const row = await tx(SYSTEM, (db) => one(db, sql, params));
  const ref = row?.provider_ref as string | undefined;
  if (!ref || (lastAsked.get(ref) ?? 0) > Date.now() - 4000) return;
  lastAsked.set(ref, Date.now());
  if (lastAsked.size > 5000) lastAsked.clear();
  await settleIfPaid(ref);
}

function orderView(o: any, role: "buyer" | "seller") {
  return {
    id: o.id,
    role,
    status: o.status,
    fulfillment: o.fulfillment,
    otherName: o.other_name,
    subtotalCents: o.subtotal_cents,
    deliveryFeeCents: o.delivery_fee_cents,
    totalCents: o.subtotal_cents + o.delivery_fee_cents,
    platformFeeCents: role === "seller" ? o.platform_fee_cents : undefined,
    sellerNetCents: role === "seller" ? o.seller_net_cents : undefined,
    currency: o.currency,
    trackingNote: o.tracking_note,
    carrier: o.carrier,
    trackingNumber: o.tracking_number,
    trackingUrl: trackingUrl(o.carrier, o.tracking_number),
    deliveryAddress: o.delivery_address,
    fromOffer: !!o.offer_id,
    checkoutId: o.checkout_id,
    createdAt: o.created_at,
    paidAt: o.paid_at,
    shippedAt: o.shipped_at,
    completedAt: o.completed_at,
    reservationExpiresAt: o.status === "pending_payment" ? o.reservation_expires_at : null,
    // An accepted offer the buyer pays for now (pay-after-acceptance), via POST /api/orders/:id/pay.
    payable: role === "buyer" && o.status === "pending_payment" && !!o.offer_id && !!o.reservation_expires_at && new Date(o.reservation_expires_at) > new Date(),
    items: (o.items ?? []).map((i: any) => ({ ...i, coverUrl: i.coverId ? publicMediaUrl(i.coverId, "thumb") : null })),
  };
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function sandboxPage(p: any, ar: boolean) {
  const amount = formatMoney(p.amount_cents, p.currency, ar ? "ar" : "en");
  const t = ar
    ? {
        badge: "وضع الاختبار — لا تُنقل أموال حقيقية",
        title: p.capture_method === "manual" ? "تفويض الدفع" : "الدفع",
        explain: p.capture_method === "manual" ? "سيتم حجز المبلغ فقط، ولن يُخصم إلا إذا قبل البائع عرضك." : "صفحة دفع تجريبية تحاكي مزوّد الدفع.",
        approve: p.capture_method === "manual" ? "وافق على التفويض" : "ادفع (تجريبي)",
        failCapture: "وافق، لكن افشل عند الخصم",
        decline: "ارفض البطاقة",
        cancel: "إلغاء والعودة",
        done: "تمت معالجة هذا الدفع.",
      }
    : {
        badge: "SANDBOX: no real money moves",
        title: p.capture_method === "manual" ? "Authorize payment" : "Pay",
        explain: p.capture_method === "manual" ? "The amount is held, and only charged if a seller accepts your offer." : "A test payment page that behaves like the payment provider.",
        approve: p.capture_method === "manual" ? "Approve authorization" : "Pay (test)",
        failCapture: "Approve, but fail at capture",
        decline: "Decline card",
        cancel: "Cancel and go back",
        done: "This payment has already been processed.",
      };
  const open = p.status === "open";
  const btn = (action: string, label: string, style: string) =>
    `<button name="action" value="${action}" style="${style}">${esc(label)}</button>`;
  return `<!doctype html><html lang="${ar ? "ar" : "en"}" dir="${ar ? "rtl" : "ltr"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(t.title)}</title><style>
body{font:16px/1.5 system-ui,sans-serif;background:#EEF1F4;color:#15202B;margin:0;display:grid;place-items:center;min-height:100vh}
main{background:#fff;border-radius:16px;padding:24px;max-width:380px;width:calc(100% - 32px);box-shadow:0 8px 30px rgb(21 32 43/.12)}
.badge{background:#FFF4E5;color:#7A3E00;border-radius:8px;padding:8px 12px;font-weight:600;font-size:14px}
.amount{font-size:36px;font-weight:700;margin:16px 0 4px}form{display:grid;gap:8px;margin-top:20px}
button{font:inherit;min-height:48px;border-radius:12px;border:1px solid #CBD2DA;background:#fff;cursor:pointer}
</style></head><body><main><div class="badge">${esc(t.badge)}</div><h1 style="font-size:20px;margin:16px 0 0">${esc(t.title)}</h1>
<div class="amount">${esc(amount)}</div><p style="color:#596474;margin:0">${esc(p.description)}</p><p style="color:#596474">${esc(t.explain)}</p>
${open ? `<form method="post">${btn("approve", t.approve, "background:#0B7A55;color:#fff;border:0;font-weight:600")}${p.capture_method === "manual" ? btn("approve_fail_capture", t.failCapture, "") : ""}${btn("decline", t.decline, "")}${btn("cancel", t.cancel, "border:0;color:#596474")}</form>` : `<p>${esc(t.done)}</p><a href="${esc(p.return_url)}">←</a>`}
</main></body></html>`;
}
