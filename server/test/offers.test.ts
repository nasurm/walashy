import { describe, expect, it } from "vitest";
import { drainJobs } from "../src/worker.js";
import { createPublishedListing, listingRow, login, ownerQuery, placeOffer } from "./helpers.js";

// Each test uses its own product (unique model name) so offers from other tests never match.
let n = 0;
const model = () => `Pixel 7 T${Date.now() % 100000}-${++n}`;

describe("offers and instant selling", () => {
  it("shows the seller the best valid offer with net proceeds; ties go to the earliest", async () => {
    const seller = await login();
    const m = model();
    const l = await createPublishedListing(seller, { brand: "Google", model: m, price: 50000, quantity: 1 });
    const [b1, b2, b3, b4] = await Promise.all([login(), login(), login(), login()]);
    await placeOffer(b1, { productId: l.productId, unitPriceCents: 40000 });
    const early = await placeOffer(b2, { productId: l.productId, unitPriceCents: 45000 });
    await placeOffer(b3, { productId: l.productId, unitPriceCents: 45000 }); // same price, later
    await placeOffer(b4, { productId: l.productId, unitPriceCents: 60000, minCondition: "like_new" }); // condition doesn't match
    // An unauthorized offer never counts.
    await b1.req("POST", "/api/offers", { productId: l.productId, unitPriceCents: 99000, minCondition: "good", quantity: 1, deliveryMode: "either", city: "Cairo", expiresInHours: 24 });

    const r = (await seller.req("GET", `/api/listings/${l.id}/offers`)).json;
    expect(r.best.offerId).toBe(early);
    expect(r.best.unitPriceCents).toBe(45000);
    expect(r.best.fulfillment).toBe("pickup"); // same city, pickup available
    expect(r.best.netCents).toBe(45000 - 2250);
    expect(r.offers).toHaveLength(3);
    // Other sellers can't read this listing's offer view.
    expect((await b1.req("GET", `/api/listings/${l.id}/offers`)).status).toBe(404);
  });

  it("sells now only at the price the seller confirmed, to whichever eligible offer the seller picks", async () => {
    const seller = await login();
    const l = await createPublishedListing(seller, { brand: "Google", model: model(), quantity: 1 });
    const [b1, b2] = await Promise.all([login(), login()]);
    const o1 = await placeOffer(b1, { productId: l.productId, unitPriceCents: 30000 });
    const seen = (await seller.req("GET", `/api/listings/${l.id}/offers`)).json.best;
    await placeOffer(b2, { productId: l.productId, unitPriceCents: 31000 });

    // A higher offer arriving doesn't stop the seller from selling to the one they chose (an unpaid high offer must
    // never be able to block real ones), but the price must be the one they saw.
    expect((await seller.req("POST", `/api/listings/${l.id}/sell-now`, { offerId: o1, expectedUnitPriceCents: 29000, confirm: true })).status).toBe(409);
    expect((await seller.req("POST", `/api/listings/${l.id}/sell-now`, { offerId: o1, expectedUnitPriceCents: seen.unitPriceCents })).status).toBe(400); // no confirm

    const ok = await seller.req("POST", `/api/listings/${l.id}/sell-now`, { offerId: o1, expectedUnitPriceCents: seen.unitPriceCents, confirm: true });
    expect(ok.status).toBe(200);
    const order = (await b1.req("GET", `/api/orders/${ok.json.orderId}`)).json;
    expect(order.status).toBe("paid"); // captured from the authorization
    expect(order.fromOffer).toBe(true);
    expect((await listingRow(l.id)).status).toBe("sold_out");
    // The other buyer's offer stays active for other sellers; it's simply no longer eligible here.
    expect((await seller.req("GET", `/api/listings/${l.id}/offers`)).json.best).toBeNull();
  });

  it("lets only one of two sellers win the same offer", async () => {
    const [s1, s2, buyer] = await Promise.all([login(), login(), login()]);
    const m = model();
    const l1 = await createPublishedListing(s1, { brand: "Google", model: m });
    const l2 = await createPublishedListing(s2, { brand: "Google", model: m });
    const offer = await placeOffer(buyer, { productId: l1.productId, unitPriceCents: 35000 });
    const [r1, r2] = await Promise.all([
      s1.req("POST", `/api/listings/${l1.id}/sell-now`, { offerId: offer, expectedUnitPriceCents: 35000, confirm: true }),
      s2.req("POST", `/api/listings/${l2.id}/sell-now`, { offerId: offer, expectedUnitPriceCents: 35000, confirm: true }),
    ]);
    expect([r1.status, r2.status].sort()).toEqual([200, 409]);
    const sold = [await listingRow(l1.id), await listingRow(l2.id)].filter((r) => r.quantity_available === 0);
    expect(sold).toHaveLength(1);
    const orders = await ownerQuery("SELECT count(*)::int AS n FROM orders WHERE offer_id = $1", [offer]);
    expect(orders[0].n).toBe(1);
  });

  it("auto-accepts only under the seller's rule and minimum net", async () => {
    const seller = await login();
    const l = await createPublishedListing(seller, { brand: "Google", model: model(), quantity: 2, price: 50000 });
    expect((await seller.req("PUT", `/api/listings/${l.id}/auto-accept`, { enabled: true, minNetCents: 40000 })).status).toBe(400); // needs confirmation
    expect((await seller.req("PUT", `/api/listings/${l.id}/auto-accept`, { enabled: true, minNetCents: 40000, confirm: true })).status).toBe(200);

    const low = await login();
    await placeOffer(low, { productId: l.productId, unitPriceCents: 41000 }); // net 41000 - 2050 = 38950 < 40000
    await drainJobs();
    expect((await listingRow(l.id)).quantity_available).toBe(2);
    expect((await seller.req("GET", "/api/notifications")).json.notifications.some((x: any) => x.type === "offer.match")).toBe(true);

    const high = await login();
    const good = await placeOffer(high, { productId: l.productId, unitPriceCents: 43000 }); // net 40850 ≥ 40000
    await drainJobs();
    const [o] = await ownerQuery("SELECT status, accepted_by FROM offers WHERE id = $1", [good]);
    expect(o).toEqual({ status: "fulfilled", accepted_by: "auto_rule" });
    expect((await listingRow(l.id)).quantity_available).toBe(1);
    const audit = await ownerQuery("SELECT actor_type, details FROM audit_log WHERE action = 'offer.auto_accepted' AND target_id = $1", [good]);
    expect(audit[0].actor_type).toBe("auto_rule");
    expect(audit[0].details.rule.minNetCents).toBe(40000);
  });

  it("releases stock and doesn't sell when capture fails", async () => {
    const seller = await login();
    const buyer = await login();
    const l = await createPublishedListing(seller, { brand: "Google", model: model(), quantity: 1 });
    const offer = await placeOffer(buyer, { productId: l.productId, unitPriceCents: 30000 }, "approve_fail_capture");
    const r = await seller.req("POST", `/api/listings/${l.id}/sell-now`, { offerId: offer, expectedUnitPriceCents: 30000, confirm: true });
    expect(r.status).toBe(200);
    const order = (await seller.req("GET", `/api/orders/${r.json.orderId}`)).json;
    expect(order.status).toBe("cancelled");
    const row = await listingRow(l.id);
    expect(row.quantity_available).toBe(1);
    expect(row.status).toBe("active");
    expect((await ownerQuery("SELECT status FROM offers WHERE id = $1", [offer]))[0].status).toBe("failed");
  });

  it("expires offers and voids the authorization; buyers can withdraw", async () => {
    const buyer = await login();
    const seller = await login();
    const l = await createPublishedListing(seller, { brand: "Google", model: model() });
    const o1 = await placeOffer(buyer, { productId: l.productId, unitPriceCents: 20000, expiresInHours: 1 });
    await ownerQuery("UPDATE offers SET expires_at = now() - interval '1 second' WHERE id = $1", [o1]);
    await ownerQuery("UPDATE jobs SET run_at = now() WHERE type = 'offers.expire' AND payload->>'offerId' = $1", [o1]);
    await drainJobs();
    const [row] = await ownerQuery("SELECT o.status, p.status AS pay FROM offers o JOIN payments p ON p.id = o.payment_id WHERE o.id = $1", [o1]);
    expect(row).toEqual({ status: "expired", pay: "cancelled" });

    const o2 = await placeOffer(buyer, { productId: l.productId, unitPriceCents: 20000 });
    expect((await buyer.req("POST", `/api/offers/${o2}/cancel`, {})).status).toBe(200);
    expect((await ownerQuery("SELECT status FROM offers WHERE id = $1", [o2]))[0].status).toBe("cancelled");
    const mine = (await buyer.req("GET", "/api/offers/mine")).json.offers;
    expect(mine.map((o: any) => o.status).sort()).toEqual(["cancelled", "expired"]);
  });

  it("matches delivery constraints", async () => {
    const seller = await login();
    const buyer = await login();
    const l = await createPublishedListing(seller, { brand: "Google", model: model(), city: "Giza", pickup: true, delivery: true, deliveryFee: 2000 });
    await placeOffer(buyer, { productId: l.productId, unitPriceCents: 25000, deliveryMode: "pickup", city: "Cairo" }); // wrong city
    await placeOffer(buyer, { productId: l.productId, unitPriceCents: 24000, deliveryMode: "delivery", maxDeliveryFeeCents: 1000 }); // fee too high
    const ok = await placeOffer(buyer, { productId: l.productId, unitPriceCents: 23000, deliveryMode: "delivery", maxDeliveryFeeCents: 2500 });
    const best = (await seller.req("GET", `/api/listings/${l.id}/offers`)).json.best;
    expect(best.offerId).toBe(ok);
    expect(best.deliveryFeeCents).toBe(2000);
    expect(best.netCents).toBe(23000 + 2000 - 1150);
  });
});
