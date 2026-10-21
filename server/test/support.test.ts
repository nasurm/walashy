import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { autoCompleteOrders } from "../src/worker.js";
import { createPublishedListing, listingRow, login, ownerQuery, photo, sandboxSubmit, staff } from "./helpers.js";

/** A paid single-item order: returns the buyer, the seller and the order id. */
async function paidOrder(opts: { quantity?: number } = {}) {
  const seller = await login();
  const buyer = await login();
  const l = await createPublishedListing(seller, { quantity: opts.quantity ?? 3 });
  const r = await buyer.req("POST", "/api/checkout", { items: [{ listingId: l.id, quantity: 1, fulfillment: "delivery" }], deliveryAddress: "12 Nile St, Cairo" }, { "idempotency-key": randomUUID() });
  await sandboxSubmit(r.json.paymentUrl, "approve");
  const order = (await buyer.req("GET", "/api/orders?role=buyer")).json.orders[0];
  return { seller, buyer, listingId: l.id, orderId: order.id as string };
}

describe("order problems and help requests", () => {
  it("lets the buyer report a problem the seller and staff can answer, and keeps it private from others", async () => {
    const { seller, buyer, orderId } = await paidOrder();
    expect((await buyer.req("GET", `/api/orders/${orderId}`)).json.canReport).toBe(true);

    const short = await buyer.req("POST", "/api/support", { kind: "order_issue", orderId, reason: "not_received", body: "late" });
    expect(short.status).toBe(400);
    const created = await buyer.req("POST", "/api/support", { kind: "order_issue", orderId, reason: "not_received", body: "It was due yesterday and hasn't come." });
    expect(created.status).toBe(200);
    const id = created.json.id;
    // One open problem per order.
    expect((await buyer.req("POST", "/api/support", { kind: "order_issue", orderId, reason: "damaged", body: "Also the box is damaged." })).status).toBe(409);

    // The seller is told, can read and reply; a stranger can't see it.
    expect((await seller.req("GET", "/api/notifications")).json.notifications.some((n: any) => n.link === `/support/${id}`)).toBe(true);
    const sellerReply = await seller.req("POST", `/api/support/${id}/messages`, { body: "Sent it today, sorry for the delay." });
    expect(sellerReply.status).toBe(200);
    expect(sellerReply.json.role).toBe("seller");
    const stranger = await login();
    expect((await stranger.req("GET", `/api/support/${id}`)).status).toBe(404);

    // Photos are private to the request.
    const up = await buyer.upload(`/api/support/${id}/photos`, await photo(7));
    expect(up.status).toBe(200);
    const photoUrl = up.json.photos[0].url;
    expect((await buyer.req("GET", photoUrl)).status).toBe(200);
    expect((await stranger.req("GET", photoUrl)).status).toBe(404);

    // The order shows the open problem; staff resolve it and both sides hear.
    expect((await buyer.req("GET", `/api/orders/${orderId}`)).json.openIssue.id).toBe(id);
    const admin = await staff("support");
    expect((await admin.req("GET", "/api/admin/support")).json.tickets.some((t: any) => t.id === id)).toBe(true);
    expect((await admin.req("POST", `/api/admin/support/${id}/resolve`, { status: "resolved", resolution: "Seller shipped it; tracking shared." })).status).toBe(200);
    const after = (await buyer.req("GET", `/api/support/${id}`)).json;
    expect(after.status).toBe("resolved");
    expect(after.messages.at(-1).body).toBe("Seller shipped it; tracking shared.");
    expect((await buyer.req("POST", `/api/support/${id}/messages`, { body: "thanks" })).status).toBe(409);
  });

  it("only the buyer of an order can report a problem with it", async () => {
    const { seller, orderId } = await paidOrder();
    expect((await seller.req("POST", "/api/support", { kind: "order_issue", orderId, reason: "other", body: "I am not the buyer here." })).status).toBe(404);
  });

  it("takes questions from anyone signed in", async () => {
    const u = await login();
    const r = await u.req("POST", "/api/support", { kind: "question", reason: "payment", subject: "Refund timing", body: "How long does a refund take to arrive?" });
    expect(r.status).toBe(200);
    expect((await u.req("GET", "/api/support")).json.tickets[0].refNo).toBe(r.json.refNo);
  });
});

describe("order completion and late dispatch", () => {
  it("completes sent orders on their own after the window, but not while a problem is open", async () => {
    const a = await paidOrder();
    const b = await paidOrder();
    for (const o of [a, b]) expect((await o.seller.req("POST", `/api/orders/${o.orderId}/fulfil`, { trackingNote: "" })).status).toBe(200);
    await a.buyer.req("POST", "/api/support", { kind: "order_issue", orderId: a.orderId, reason: "not_as_described", body: "Battery is 70%, not 90% as listed." });
    await ownerQuery("UPDATE orders SET shipped_at = now() - interval '20 days' WHERE id = ANY($1)", [[a.orderId, b.orderId]]);
    await autoCompleteOrders();
    expect((await a.buyer.req("GET", `/api/orders/${a.orderId}`)).json.status).toBe("shipped");
    expect((await b.buyer.req("GET", `/api/orders/${b.orderId}`)).json.status).toBe("completed");
    expect((await ownerQuery("SELECT 1 FROM payouts WHERE order_id = $1", [b.orderId])).length).toBe(1);
  });

  it("reminds the buyer two days before an order completes on its own", async () => {
    const o = await paidOrder();
    await o.seller.req("POST", `/api/orders/${o.orderId}/fulfil`, { trackingNote: "" });
    await ownerQuery("UPDATE orders SET shipped_at = now() - interval '12 days 1 hour' WHERE id = $1", [o.orderId]);
    await autoCompleteOrders();
    await autoCompleteOrders(); // once only
    const n = (await o.buyer.req("GET", "/api/notifications")).json.notifications.filter((x: any) => x.type === "order.confirm_reminder");
    expect(n).toHaveLength(1);
  });

  it("lets the buyer cancel for a refund when the seller doesn't send in time, and restocks the listing", async () => {
    const o = await paidOrder({ quantity: 1 });
    expect((await listingRow(o.listingId)).quantity_available).toBe(0);
    expect((await o.buyer.req("POST", `/api/orders/${o.orderId}/cancel-late`, {})).status).toBe(409); // not late yet
    await ownerQuery("UPDATE orders SET paid_at = now() - interval '10 days' WHERE id = $1", [o.orderId]);
    expect((await o.buyer.req("GET", `/api/orders/${o.orderId}`)).json.canCancelLate).toBe(true);
    expect((await o.buyer.req("POST", `/api/orders/${o.orderId}/cancel-late`, {})).status).toBe(200);
    const l = await listingRow(o.listingId);
    expect(l.quantity_available).toBe(1);
    expect(l.status).toBe("active");
    expect((await ownerQuery("SELECT reason FROM refunds WHERE order_id = $1", [o.orderId]))[0].reason).toBe("not_shipped_in_time");
  });
});

describe("shipment tracking", () => {
  it("records the courier and number when sending, links to the courier, and can be corrected", async () => {
    const o = await paidOrder();
    expect((await o.seller.req("POST", `/api/orders/${o.orderId}/fulfil`, { carrier: "smsa", trackingNumber: "bad number!" })).status).toBe(400);
    expect((await o.seller.req("POST", `/api/orders/${o.orderId}/fulfil`, { carrier: "smsa", trackingNumber: "2900 1234 5678" })).status).toBe(200);
    let view = (await o.buyer.req("GET", `/api/orders/${o.orderId}`)).json;
    expect(view.trackingNumber).toBe("290012345678");
    expect(view.trackingUrl).toBe("https://www.smsaexpress.com/trackingdetails?tracknumbers=290012345678");
    expect((await o.buyer.req("PUT", `/api/orders/${o.orderId}/tracking`, { carrier: "dhl", trackingNumber: "1234567890" })).status).toBe(409);
    expect((await o.seller.req("PUT", `/api/orders/${o.orderId}/tracking`, { carrier: "aramex", trackingNumber: "45127788" })).status).toBe(200);
    view = (await o.buyer.req("GET", `/api/orders/${o.orderId}`)).json;
    expect(view.carrier).toBe("aramex");
    expect((await o.buyer.req("GET", "/api/notifications")).json.notifications.some((n: any) => n.type === "order.tracking")).toBe(true);
  });
});
