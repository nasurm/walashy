import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { deliverEvent, signSandboxPayload } from "../src/adapters/payments/sandbox.js";
import { drainJobs } from "../src/worker.js";
import { createPublishedListing, getApp, listingRow, login, ownerQuery, sandboxSubmit, staff, ORIGIN } from "./helpers.js";

async function checkout(buyer: Awaited<ReturnType<typeof login>>, items: any[], key = randomUUID(), extra: Record<string, unknown> = {}) {
  return buyer.req("POST", "/api/checkout", { items, deliveryAddress: "12 Nile St, Cairo", ...extra }, { "idempotency-key": key });
}

describe("multi-item checkout", () => {
  it("buys 12 units from two sellers as two fulfilments under one payment", async () => {
    const s1 = await login();
    const s2 = await login();
    const buyer = await login();
    const a = await createPublishedListing(s1, { quantity: 20, price: 30000, deliveryFee: 1000 });
    const b = await createPublishedListing(s2, { quantity: 5, price: 90000, deliveryFee: 0 });

    const quote = await buyer.req("POST", "/api/checkout/quote", {
      items: [
        { listingId: a.id, quantity: 10, fulfillment: "delivery" },
        { listingId: b.id, quantity: 2, fulfillment: "pickup" },
      ],
    });
    expect(quote.json.fulfillments).toHaveLength(2);
    expect(quote.json.totalCents).toBe(10 * 30000 + 1000 + 2 * 90000);

    const r = await checkout(buyer, [
      { listingId: a.id, quantity: 10, fulfillment: "delivery" },
      { listingId: b.id, quantity: 2, fulfillment: "pickup" },
    ]);
    expect(r.status).toBe(200);
    expect(r.json.paymentUrl).toMatch(/^\/sandbox\/pay\/sbx_/);
    // Reserved, not sold.
    expect((await listingRow(a.id)).quantity_available).toBe(10);
    expect((await buyer.req("GET", `/api/checkouts/${r.json.checkoutId}`)).json.orders.every((o: any) => o.status === "pending_payment")).toBe(true);

    await sandboxSubmit(r.json.paymentUrl, "approve");
    const c = (await buyer.req("GET", `/api/checkouts/${r.json.checkoutId}`)).json;
    expect(c.status).toBe("paid");
    expect(c.orders).toHaveLength(2);
    expect(c.orders.every((o: any) => o.status === "paid")).toBe(true);

    // Each seller sees only their own order, with net proceeds after the 5% fee.
    const sellerOrders = (await s1.req("GET", "/api/orders?role=seller")).json.orders;
    expect(sellerOrders).toHaveLength(1);
    expect(sellerOrders[0].sellerNetCents).toBe(300000 + 1000 - 15000);
    expect((await s2.req("GET", `/api/orders/${sellerOrders[0].id}`)).status).toBe(404);
  });

  it("is idempotent per Idempotency-Key and rejects a reused key for a different cart", async () => {
    const s = await login();
    const buyer = await login();
    const l = await createPublishedListing(s, { quantity: 5 });
    const key = randomUUID();
    const items = [{ listingId: l.id, quantity: 2, fulfillment: "pickup" }];
    const first = await checkout(buyer, items, key);
    const second = await checkout(buyer, items, key);
    expect(second.json.checkoutId).toBe(first.json.checkoutId);
    expect(second.json.replayed).toBe(true);
    expect((await listingRow(l.id)).quantity_available).toBe(3); // reserved once
    const different = await checkout(buyer, [{ listingId: l.id, quantity: 1, fulfillment: "pickup" }], key);
    expect(different.status).toBe(409);
  });

  it("never oversells under concurrent checkouts", async () => {
    const s = await login();
    const l = await createPublishedListing(s, { quantity: 10 });
    const buyers = await Promise.all(Array.from({ length: 8 }, () => login()));
    const results = await Promise.all(buyers.map((b) => checkout(b, [{ listingId: l.id, quantity: 3, fulfillment: "pickup" }])));
    const ok = results.filter((r) => r.status === 200);
    expect(ok).toHaveLength(3); // 3 × 3 = 9 ≤ 10; a 4th would need 12
    expect(results.filter((r) => r.status === 409)).toHaveLength(5);
    const row = await listingRow(l.id);
    expect(row.quantity_available).toBe(1);
    const reserved = await ownerQuery("SELECT coalesce(sum(i.quantity), 0)::int AS n FROM order_items i JOIN orders o ON o.id = i.order_id WHERE i.listing_id = $1 AND o.status = 'pending_payment'", [l.id]);
    expect(reserved[0].n).toBe(9);
  });

  it("releases the reservation and doesn't sell when payment fails", async () => {
    const s = await login();
    const buyer = await login();
    const l = await createPublishedListing(s, { quantity: 1 });
    const r = await checkout(buyer, [{ listingId: l.id, quantity: 1, fulfillment: "pickup" }]);
    expect((await listingRow(l.id)).status).toBe("sold_out");
    await sandboxSubmit(r.json.paymentUrl, "decline");
    const row = await listingRow(l.id);
    expect(row.quantity_available).toBe(1);
    expect(row.status).toBe("active");
    const c = (await buyer.req("GET", `/api/checkouts/${r.json.checkoutId}`)).json;
    expect(c.status).toBe("cancelled");
    expect(c.orders[0].status).toBe("cancelled");
    const notes = (await buyer.req("GET", "/api/notifications")).json.notifications;
    expect(notes.some((n: any) => n.type === "payment.failed")).toBe(true);
  });

  it("releases expired reservations, and refunds a late payment if the stock was sold meanwhile", async () => {
    const s = await login();
    const late = await login();
    const other = await login();
    const l = await createPublishedListing(s, { quantity: 1 });
    const r = await checkout(late, [{ listingId: l.id, quantity: 1, fulfillment: "pickup" }]);
    // Reservation expires before payment: the expiry job releases stock but we keep the session open
    // on the provider side to simulate a payment racing the expiry.
    await ownerQuery("UPDATE checkouts SET expires_at = now() - interval '1 minute' WHERE id = $1", [r.json.checkoutId]);
    await ownerQuery("UPDATE orders SET status = 'cancelled' WHERE checkout_id = $1", [r.json.checkoutId]);
    await ownerQuery("UPDATE listings SET quantity_available = 1, status = 'active' WHERE id = $1", [l.id]);
    // Someone else buys the unit.
    const r2 = await checkout(other, [{ listingId: l.id, quantity: 1, fulfillment: "pickup" }]);
    await sandboxSubmit(r2.json.paymentUrl, "approve");
    // Now the late payment lands.
    await sandboxSubmit(r.json.paymentUrl, "approve");
    const orders = (await late.req("GET", `/api/checkouts/${r.json.checkoutId}`)).json.orders;
    expect(orders[0].status).toBe("refunded");
    const refunds = await ownerQuery("SELECT status FROM refunds WHERE order_id = $1", [orders[0].id]);
    expect(refunds[0].status).toBe("succeeded");
    expect((await listingRow(l.id)).quantity_available).toBe(0);

    // The regular expiry path: unpaid checkout is released by the worker.
    const l2 = await createPublishedListing(s, { quantity: 2 });
    const r3 = await checkout(other, [{ listingId: l2.id, quantity: 2, fulfillment: "pickup" }]);
    await ownerQuery("UPDATE jobs SET run_at = now() WHERE type = 'checkout.expire' AND payload->>'checkoutId' = $1", [r3.json.checkoutId]);
    await drainJobs();
    expect((await listingRow(l2.id)).quantity_available).toBe(2);
    expect((await other.req("GET", `/api/checkouts/${r3.json.checkoutId}`)).json.status).toBe("cancelled");
  });
});

describe("payment webhooks", () => {
  it("processes a duplicated webhook exactly once", async () => {
    const s = await login();
    const buyer = await login();
    const l = await createPublishedListing(s, { quantity: 3 });
    const r = await checkout(buyer, [{ listingId: l.id, quantity: 1, fulfillment: "pickup" }]);
    await sandboxSubmit(r.json.paymentUrl, "approve");
    const [ev] = await ownerQuery("SELECT payload FROM sandbox_events WHERE type = 'payment.succeeded' ORDER BY created_at DESC LIMIT 1");
    const before = await ownerQuery("SELECT count(*)::int AS n FROM notifications WHERE user_id = $1", [s.id]);
    for (let i = 0; i < 3; i++) await deliverEvent(ev.payload);
    const app = await getApp();
    const raw = JSON.stringify(ev.payload);
    const res = await app.inject({ method: "POST", url: "/api/webhooks/payments/sandbox", headers: { "content-type": "application/json", "x-sandbox-signature": signSandboxPayload(raw) }, payload: raw });
    expect(res.json()).toEqual({ received: true, duplicate: true });
    const after = await ownerQuery("SELECT count(*)::int AS n FROM notifications WHERE user_id = $1", [s.id]);
    expect(after[0].n).toBe(before[0].n);
    const events = await ownerQuery("SELECT count(*)::int AS n FROM payment_events WHERE event_id = $1", [ev.payload.id]);
    expect(events[0].n).toBe(1);
  });

  it("rejects forged, tampered and replayed-old webhooks", async () => {
    const app = await getApp();
    const raw = JSON.stringify({ id: "evt_forged", type: "payment.succeeded", created: 0, data: { ref: "sbx_x" } });
    const post = (sig: string, body = raw) =>
      app.inject({ method: "POST", url: "/api/webhooks/payments/sandbox", headers: { "content-type": "application/json", "x-sandbox-signature": sig, origin: ORIGIN }, payload: body });
    expect((await post("t=1,v1=deadbeef")).statusCode).toBe(400);
    expect((await post(signSandboxPayload(raw), raw.replace("sbx_x", "sbx_y"))).statusCode).toBe(400);
    expect((await post(signSandboxPayload(raw, Math.floor(Date.now() / 1000) - 3600))).statusCode).toBe(400);
  });

  it("reconciles a payment whose webhook never arrived", async () => {
    const s = await login();
    const buyer = await login();
    const l = await createPublishedListing(s, { quantity: 1 });
    const r = await checkout(buyer, [{ listingId: l.id, quantity: 1, fulfillment: "pickup" }]);
    const { setSandboxDeliverer } = await import("../src/adapters/payments/sandbox.js");
    setSandboxDeliverer(async () => false); // the provider can't reach us
    try {
      await sandboxSubmit(r.json.paymentUrl, "approve");
    } finally {
      // restore in-process delivery
      const app = await getApp();
      setSandboxDeliverer(async (raw, sig) => (await app.inject({ method: "POST", url: "/api/webhooks/payments/sandbox", headers: { "content-type": "application/json", "x-sandbox-signature": sig }, payload: raw })).statusCode === 200);
    }
    const status = async () => (await ownerQuery("SELECT status FROM checkouts WHERE id = $1", [r.json.checkoutId]))[0].status;
    expect(await status()).toBe("pending_payment");
    await ownerQuery("UPDATE payments SET updated_at = now() - interval '5 minutes' WHERE id = (SELECT payment_id FROM checkouts WHERE id = $1)", [r.json.checkoutId]);
    await ownerQuery("UPDATE sandbox_events SET created_at = now() - interval '5 minutes' WHERE delivered_at IS NULL");
    const { handlers } = await import("../src/worker.js");
    await handlers["payments.reconcile"]({});
    expect(await status()).toBe("paid");
  });

  it("settles a payment as soon as the buyer comes back, even before its webhook", async () => {
    const s = await login();
    const buyer = await login();
    const l = await createPublishedListing(s, { quantity: 1 });
    const r = await checkout(buyer, [{ listingId: l.id, quantity: 1, fulfillment: "pickup" }]);
    const { setSandboxDeliverer } = await import("../src/adapters/payments/sandbox.js");
    setSandboxDeliverer(async () => false);
    try {
      await sandboxSubmit(r.json.paymentUrl, "approve");
    } finally {
      const app = await getApp();
      setSandboxDeliverer(async (raw, sig) => (await app.inject({ method: "POST", url: "/api/webhooks/payments/sandbox", headers: { "content-type": "application/json", "x-sandbox-signature": sig }, payload: raw })).statusCode === 200);
    }
    expect((await buyer.req("GET", `/api/checkouts/${r.json.checkoutId}`)).json.status).toBe("paid");
  });
});

describe("after the sale", () => {
  it("tracks fulfilment, completes, pays out, and allows one verified review", async () => {
    const s = await login();
    const buyer = await login();
    const l = await createPublishedListing(s, { quantity: 2, price: 50000 });
    const r = await checkout(buyer, [{ listingId: l.id, quantity: 1, fulfillment: "delivery" }]);
    await sandboxSubmit(r.json.paymentUrl, "approve");
    const orderId = (await buyer.req("GET", `/api/checkouts/${r.json.checkoutId}`)).json.orders[0].id;

    const order = (await buyer.req("GET", `/api/orders/${orderId}`)).json;
    // Reviews only after completion.
    expect((await buyer.req("POST", `/api/orders/${orderId}/reviews`, { orderItemId: order.items[0].id, rating: 5 })).status).toBe(403);
    expect((await buyer.req("POST", `/api/orders/${orderId}/fulfil`, { trackingNote: "x" })).status).toBe(404); // not the seller
    expect((await s.req("POST", `/api/orders/${orderId}/fulfil`, { trackingNote: "Courier ref 123" })).json.status).toBe("shipped");
    expect((await buyer.req("POST", `/api/orders/${orderId}/confirm-received`, {})).status).toBe(200);

    const rev = await buyer.req("POST", `/api/orders/${orderId}/reviews`, { orderItemId: order.items[0].id, rating: 5, body: "As described" });
    expect(rev.status).toBe(200);
    expect((await buyer.req("POST", `/api/orders/${orderId}/reviews`, { orderItemId: order.items[0].id, rating: 1 })).status).toBe(409);
    const seller = (await (await login()).req("GET", `/api/sellers/${s.id}`)).json;
    expect(seller.rating).toEqual({ average: 5, count: 1 });

    // Payout after the hold period.
    await ownerQuery("UPDATE payouts SET available_at = now() WHERE order_id = $1", [orderId]);
    const { handlers } = await import("../src/worker.js");
    await handlers["payouts.process"]({});
    const [po] = await ownerQuery("SELECT status, amount_cents FROM payouts WHERE order_id = $1", [orderId]);
    expect(po).toEqual({ status: "paid", amount_cents: 50000 + 500 - 2500 });

    // Reorder lists what's still available.
    const re = await buyer.req("POST", `/api/orders/${orderId}/reorder`, {});
    expect(re.json.items[0]).toMatchObject({ listingId: l.id, available: 1 });
  });

  it("refunds through finance staff and holds payouts during disputes", async () => {
    const s = await login();
    const buyer = await login();
    const fin = await staff("finance");
    const l = await createPublishedListing(s, { quantity: 3, price: 20000 });

    const r = await checkout(buyer, [{ listingId: l.id, quantity: 1, fulfillment: "pickup" }]);
    await sandboxSubmit(r.json.paymentUrl, "approve");
    const orderId = (await buyer.req("GET", `/api/checkouts/${r.json.checkoutId}`)).json.orders[0].id;
    expect((await fin.req("POST", `/api/admin/orders/${orderId}/refund`, { amountCents: 999999, reason: "too much" })).status).toBe(400);
    const ref = await fin.req("POST", `/api/admin/orders/${orderId}/refund`, { amountCents: 20000, reason: "Buyer changed mind before pickup" });
    expect(ref.status).toBe(200);
    expect((await buyer.req("GET", `/api/orders/${orderId}`)).json.status).toBe("refunded");
    const [p] = await ownerQuery("SELECT status, amount_refunded_cents FROM payments WHERE id = (SELECT payment_id FROM orders WHERE id = $1)", [orderId]);
    expect(p).toEqual({ status: "refunded", amount_refunded_cents: 20000 });
    const audit = await ownerQuery("SELECT actor_type, details FROM audit_log WHERE action = 'admin.refund.requested' AND target_id = $1", [orderId]);
    expect(audit[0].actor_type).toBe("staff");

    // Dispute: payout goes on hold, and returns to pending if the dispute is won.
    const r2 = await checkout(buyer, [{ listingId: l.id, quantity: 1, fulfillment: "pickup" }]);
    await sandboxSubmit(r2.json.paymentUrl, "approve");
    const o2 = (await buyer.req("GET", `/api/checkouts/${r2.json.checkoutId}`)).json.orders[0].id;
    await s.req("POST", `/api/orders/${o2}/fulfil`, {});
    await buyer.req("POST", `/api/orders/${o2}/confirm-received`, {});
    const payId = (await ownerQuery("SELECT payment_id FROM orders WHERE id = $1", [o2]))[0].payment_id;
    expect((await fin.req("POST", `/api/admin/payments/${payId}/simulate-dispute`, {})).status).toBe(200);
    expect((await ownerQuery("SELECT status FROM payouts WHERE order_id = $1", [o2]))[0].status).toBe("on_hold");
    expect((await ownerQuery("SELECT status FROM orders WHERE id = $1", [o2]))[0].status).toBe("disputed");
    const [d] = await ownerQuery("SELECT id FROM disputes WHERE order_id = $1", [o2]);
    await fin.req("POST", `/api/admin/disputes/${d.id}/simulate-close`, { outcome: "won" });
    expect((await ownerQuery("SELECT status FROM payouts WHERE order_id = $1", [o2]))[0].status).toBe("pending");
    expect((await ownerQuery("SELECT status FROM orders WHERE id = $1", [o2]))[0].status).toBe("completed");
  });
});
