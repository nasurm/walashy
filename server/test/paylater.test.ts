import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { payments } from "../src/adapters/payments/index.js";
import { paylinkMobile } from "../src/adapters/payments/paylink.js";
import { createPublishedListing, listingRow, login, ownerQuery, reauth, sandboxSubmit, staff } from "./helpers.js";

// The sandbox with Paylink's limits: no card hold, refunds and payouts done by staff, payer mobile required.
const PAYLINK_LIKE = { hold: false, apiRefunds: false, apiPayouts: false, payerMobile: true };
const original = { ...payments.features };
beforeAll(() => void Object.assign(payments.features, PAYLINK_LIKE));
afterAll(() => void Object.assign(payments.features, original));

let n = 0;
const model = () => `Galaxy A5 P${Date.now() % 100000}-${++n}`;
const offer = (productId: string, unitPriceCents: number) => ({
  productId, unitPriceCents, minCondition: "good", quantity: 1, deliveryMode: "either", city: "Cairo", maxDeliveryFeeCents: 1000, expiresInHours: 24,
});

async function acceptedOrder() {
  const seller = await login();
  const buyer = await login();
  const l = await createPublishedListing(seller, { brand: "Samsung", model: model(), quantity: 1, price: 50000 });
  const placed = await buyer.req("POST", "/api/offers", offer(l.productId, 42000));
  const sold = await seller.req("POST", `/api/listings/${l.id}/sell-now`, { offerId: placed.json.offerId, expectedUnitPriceCents: 42000, confirm: true });
  return { seller, buyer, l, placed, orderId: sold.json.orderId as string, sold };
}

describe("offers paid after acceptance (providers without a card hold)", () => {
  it("places the offer without paying, reserves the phone on acceptance, and completes once the buyer pays", async () => {
    const { buyer, l, placed, orderId, sold } = await acceptedOrder();
    expect(placed.status).toBe(200);
    expect(placed.json).toMatchObject({ authorizeUrl: null, payLater: true });
    expect(sold.status).toBe(200);

    let order = (await buyer.req("GET", `/api/orders/${orderId}`)).json;
    expect(order).toMatchObject({ status: "pending_payment", fromOffer: true, payable: true });
    expect(new Date(order.reservationExpiresAt).getTime()).toBeGreaterThan(Date.now() + 23 * 3_600_000);
    expect((await listingRow(l.id)).quantity_available).toBe(0); // held for this buyer

    // Paying twice in a row reuses the same payment page.
    const pay = await buyer.req("POST", `/api/orders/${orderId}/pay`, {});
    expect(pay.status).toBe(200);
    expect((await buyer.req("POST", `/api/orders/${orderId}/pay`, {})).json.paymentUrl).toBe(pay.json.paymentUrl);
    const stranger = await login();
    expect((await stranger.req("POST", `/api/orders/${orderId}/pay`, {})).status).toBe(404);

    await sandboxSubmit(pay.json.paymentUrl, "approve");
    order = (await buyer.req("GET", `/api/orders/${orderId}`)).json;
    expect(order).toMatchObject({ status: "paid", payable: false });
    const [o] = await ownerQuery("SELECT status FROM offers WHERE id = $1", [placed.json.offerId]);
    expect(o.status).toBe("fulfilled");
  });

  it("puts the phone back on sale when the buyer doesn't pay in time", async () => {
    const { buyer, l, placed, orderId } = await acceptedOrder();
    await buyer.req("POST", `/api/orders/${orderId}/pay`, {}); // opened the page, never paid
    await ownerQuery("UPDATE orders SET reservation_expires_at = now() - interval '1 minute' WHERE id = $1", [orderId]);
    const { handlers } = await import("../src/worker.js");
    await handlers["orders.expire_unpaid"]({ orderId });

    expect((await buyer.req("GET", `/api/orders/${orderId}`)).json.status).toBe("cancelled");
    expect((await listingRow(l.id)).quantity_available).toBe(1);
    expect((await ownerQuery("SELECT status FROM offers WHERE id = $1", [placed.json.offerId]))[0].status).toBe("expired");
    expect((await buyer.req("POST", `/api/orders/${orderId}/pay`, {})).status).toBe(409);
  });

  it("asks for a mobile number before an offer when the provider needs one", async () => {
    const seller = await login();
    const buyer = await login();
    const l = await createPublishedListing(seller, { brand: "Samsung", model: model() });
    // An e-mail-only account (any valid ciphertext will do for the address).
    await ownerQuery("UPDATE users SET email_hash = 'test-' || id, email_enc = phone_enc, phone_hash = NULL, phone_enc = NULL WHERE id = $1", [buyer.id]);
    const r = await buyer.req("POST", "/api/offers", offer(l.productId, 30000));
    expect(r.status).toBe(422);
    expect(r.json.error.code).toBe("phone_required");
    // A contact mobile for payments (no code needed) is enough.
    expect((await buyer.req("PUT", "/api/me/pay-mobile", { mobile: "12" })).status).toBe(400);
    expect((await buyer.req("PUT", "/api/me/pay-mobile", { mobile: "0501234567" })).json).toMatchObject({ ok: true, last4: "4567" });
    expect((await buyer.req("POST", "/api/offers", offer(l.productId, 30000))).status).toBe(200);
  });

  it("leaves refunds and payouts to staff, who confirm them in the console", async () => {
    const { seller, buyer, orderId } = await acceptedOrder();
    const pay = await buyer.req("POST", `/api/orders/${orderId}/pay`, {});
    await sandboxSubmit(pay.json.paymentUrl, "approve");
    const fin = await staff("finance");

    // Payout: nothing is sent automatically; finance sees the IBAN, transfers, and marks it paid.
    await seller.req("POST", `/api/orders/${orderId}/fulfil`, { trackingNote: "Courier 1" });
    await buyer.req("POST", `/api/orders/${orderId}/confirm-received`, {});
    await ownerQuery("UPDATE payouts SET available_at = now() WHERE order_id = $1", [orderId]);
    const { handlers } = await import("../src/worker.js");
    await handlers["payouts.process"]({});
    const [po] = await ownerQuery("SELECT id, status FROM payouts WHERE order_id = $1", [orderId]);
    expect(po.status).toBe("pending");
    expect((await fin.req("GET", `/api/admin/payouts/${po.id}/bank`)).status).toBe(409); // seller has no IBAN yet
    expect((await fin.req("POST", `/api/admin/payouts/${po.id}/mark-paid`, { reference: "TRF-1001" })).status).toBe(200);
    expect((await ownerQuery("SELECT status, provider_ref FROM payouts WHERE id = $1", [po.id]))[0]).toEqual({ status: "paid", provider_ref: "TRF-1001" });

    // Refund: recorded as pending until finance confirms they refunded in the provider's dashboard.
    const r = await fin.req("POST", `/api/admin/orders/${orderId}/refund`, { amountCents: 10000, reason: "Partial: scratch not described" });
    expect(r.json).toMatchObject({ ok: true, manual: true });
    expect((await ownerQuery("SELECT status FROM refunds WHERE id = $1", [r.json.refundId]))[0].status).toBe("pending");
    expect((await buyer.req("POST", `/api/admin/refunds/${r.json.refundId}/confirm`, { reference: "x1" })).status).toBe(403);
    expect((await fin.req("POST", `/api/admin/refunds/${r.json.refundId}/confirm`, { reference: "PL-RF-77" })).status).toBe(200);
    expect((await fin.req("POST", `/api/admin/refunds/${r.json.refundId}/confirm`, { reference: "PL-RF-77" })).status).toBe(409);
    const [refund] = await ownerQuery("SELECT status, provider_ref FROM refunds WHERE id = $1", [r.json.refundId]);
    expect(refund).toEqual({ status: "succeeded", provider_ref: "PL-RF-77" });
    const [p] = await ownerQuery("SELECT p.status, p.amount_refunded_cents FROM payments p JOIN orders o ON o.payment_id = p.id WHERE o.id = $1", [orderId]);
    expect(p).toEqual({ status: "partially_refunded", amount_refunded_cents: 10000 });

    // Already refunded in the dashboard: recorded and settled in one step with its reference.
    const once = await fin.req("POST", `/api/admin/orders/${orderId}/refund`, { amountCents: 5000, reason: "Shipping refund", reference: "PL-RF-78" });
    expect(once.json).toMatchObject({ ok: true, manual: true, settled: true });
    expect((await ownerQuery("SELECT status, provider_ref FROM refunds WHERE id = $1", [once.json.refundId]))[0]).toEqual({ status: "succeeded", provider_ref: "PL-RF-78" });
  });

  it("holds payouts for 72 hours after the seller's IBAN changes, and shows staff why", async () => {
    const { seller, buyer, orderId } = await acceptedOrder();
    const pay = await buyer.req("POST", `/api/orders/${orderId}/pay`, {});
    await sandboxSubmit(pay.json.paymentUrl, "approve");
    await seller.req("POST", `/api/orders/${orderId}/fulfil`, { trackingNote: "Courier 2" });
    await buyer.req("POST", `/api/orders/${orderId}/confirm-received`, {});
    await reauth(seller.req);
    expect((await seller.req("PUT", "/api/me/payout", { holderName: "Sara Alqahtani", iban: "SA03 8000 0000 6080 1016 7519", confirm: true })).status).toBe(200);

    const fin = await staff("finance");
    const [po] = await ownerQuery("SELECT id FROM payouts WHERE order_id = $1", [orderId]);
    const bank = (await fin.req("GET", `/api/admin/payouts/${po.id}/bank`)).json;
    expect(bank.ibanChangedAt).toBeTruthy();
    expect(new Date(bank.holdUntil).getTime()).toBeGreaterThan(Date.now() + 71 * 3_600_000);
    const held = await fin.req("POST", `/api/admin/payouts/${po.id}/mark-paid`, { reference: "TRF-2001" });
    expect(held.status).toBe(409);
    expect(held.json.error.message).toMatch(/72 hours/);

    await ownerQuery("UPDATE users SET payout_changed_at = now() - interval '73 hours' WHERE id = $1", [seller.id]);
    expect((await fin.req("GET", `/api/admin/payouts/${po.id}/bank`)).json.holdUntil).toBeNull();
    expect((await fin.req("POST", `/api/admin/payouts/${po.id}/mark-paid`, { reference: "TRF-2001" })).status).toBe(200);
  });
});

describe("pay-later offers can't be used to block sellers", () => {
  it("allows a few open offers at a believable price", async () => {
    const seller = await login();
    const buyer = await login();
    const l = await createPublishedListing(seller, { brand: "Samsung", model: model(), price: 50000 });
    const tooHigh = await buyer.req("POST", "/api/offers", offer(l.productId, 80000)); // more than 1.5× the dearest listing
    expect(tooHigh.status).toBe(400);
    expect(tooHigh.json.error.message).toContain("750 SAR");
    for (let i = 0; i < 3; i++) expect((await buyer.req("POST", "/api/offers", offer(l.productId, 40000 + i))).status).toBe(200);
    const fourth = await buyer.req("POST", "/api/offers", offer(l.productId, 40100));
    expect(fourth.status).toBe(409);
    expect(fourth.json.error.message).toMatch(/too many offers/);
  });

  it("lets the seller pick a real offer over a higher unpaid one, and shuts out buyers who don't pay", async () => {
    const [s1, s2, s3, griefer, honest] = await Promise.all([login(), login(), login(), login(), login()]);
    const l1 = await createPublishedListing(s1, { brand: "Samsung", model: model(), price: 50000 });
    const l2 = await createPublishedListing(s2, { brand: "Samsung", model: model(), price: 50000 });
    const l3 = await createPublishedListing(s3, { brand: "Samsung", model: model(), price: 50000 });
    await griefer.req("POST", "/api/offers", offer(l1.productId, 70000));
    const queued = (await griefer.req("POST", "/api/offers", offer(l2.productId, 60000))).json.offerId;
    const bait = (await griefer.req("POST", "/api/offers", offer(l3.productId, 65000))).json.offerId;
    const real = (await honest.req("POST", "/api/offers", offer(l1.productId, 42000))).json.offerId;

    // The higher offer doesn't block the one the seller chose.
    expect((await s1.req("POST", `/api/listings/${l1.id}/sell-now`, { offerId: real, expectedUnitPriceCents: 42000, confirm: true })).status).toBe(200);

    // Another seller accepts one of the griefer's offers, which is never paid.
    const sold = await s3.req("POST", `/api/listings/${l3.id}/sell-now`, { offerId: bait, expectedUnitPriceCents: 65000, confirm: true });
    expect(sold.status).toBe(200);
    await ownerQuery("UPDATE orders SET reservation_expires_at = now() - interval '1 minute' WHERE id = $1", [sold.json.orderId]);
    const { handlers } = await import("../src/worker.js");
    await handlers["orders.expire_unpaid"]({ orderId: sold.json.orderId });

    // Their other unpaid offers are withdrawn, and they can't make new ones for now.
    expect((await ownerQuery("SELECT status FROM offers WHERE id = $1", [queued]))[0].status).toBe("cancelled");
    const again = await griefer.req("POST", "/api/offers", offer(l2.productId, 45000));
    expect(again.status).toBe(403);

    // Even an offer of theirs still standing is skipped by automatic acceptance.
    await ownerQuery("UPDATE offers SET status = 'active' WHERE id = $1", [queued]);
    await honest.req("POST", "/api/offers", offer(l2.productId, 41000));
    await s2.req("PUT", `/api/listings/${l2.id}/auto-accept`, { enabled: true, minNetCents: 100, confirm: true });
    await handlers["offers.match"]({ listingId: l2.id });
    const [order] = await ownerQuery("SELECT o.buyer_id FROM orders o JOIN order_items i ON i.order_id = o.id WHERE i.listing_id = $1", [l2.id]);
    expect(order.buyer_id).toBe(honest.id);
  });
});

describe("Paylink adapter", () => {
  it("sends Saudi mobiles in local form and others as digits", () => {
    expect(paylinkMobile("+966501234567")).toBe("0501234567");
    expect(paylinkMobile("+201001234567")).toBe("201001234567");
  });
});
