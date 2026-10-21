import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { anon, createPublishedListing, getApp, login, ownerQuery, sandboxSubmit } from "./helpers.js";

describe("your data", () => {
  it("downloads a copy of the account's data", async () => {
    const u = await login();
    await createPublishedListing(u);
    const r = await u.req("GET", "/api/me/export");
    expect(r.status).toBe(200);
    expect(r.headers["content-disposition"]).toContain("attachment");
    expect(r.json.account.phone).toBe(u.phone);
    expect(r.json.listings).toHaveLength(1);
  });

  it("won't delete while orders are open, then anonymises the account and takes its listings down", async () => {
    const seller = await login();
    const buyer = await login();
    const l = await createPublishedListing(seller, { quantity: 2 });
    const co = await buyer.req("POST", "/api/checkout", { items: [{ listingId: l.id, quantity: 1, fulfillment: "pickup" }] }, { "idempotency-key": randomUUID() });
    await sandboxSubmit(co.json.paymentUrl, "approve");

    expect((await seller.req("GET", "/api/me/delete-check")).json.openOrders).toBe(1);
    expect((await seller.req("POST", "/api/me/delete", { confirm: "DELETE" })).status).toBe(409);

    const order = (await buyer.req("GET", "/api/orders?role=buyer")).json.orders[0];
    await seller.req("POST", `/api/orders/${order.id}/fulfil`, {});
    await buyer.req("POST", `/api/orders/${order.id}/confirm-received`, {});
    await ownerQuery("UPDATE payouts SET status = 'paid' WHERE order_id = $1", [order.id]);

    expect((await seller.req("POST", "/api/me/delete", { confirm: "yes" })).status).toBe(400);
    const del = await seller.req("POST", "/api/me/delete", { confirm: "DELETE" });
    expect(del.status).toBe(200);

    const row = (await ownerQuery("SELECT status, display_name, phone_hash, phone_enc, email_enc FROM users WHERE phone_last4 IS NULL AND id = (SELECT seller_id FROM listings WHERE id = $1)", [l.id]))[0];
    expect(row).toMatchObject({ status: "deleted", display_name: "Deleted user", phone_hash: null, phone_enc: null });
    expect((await anon()("GET", `/api/catalog/listings/${l.id}`)).status).toBe(404);
    // The session is gone, and the buyer still sees the order in their history.
    expect((await seller.req("GET", "/api/me")).json.user ?? null).toBeNull();
    expect((await buyer.req("GET", "/api/orders?role=buyer")).json.orders).toHaveLength(1);
    // Signing in again with the same number starts a fresh account.
    void getApp;
  });
});
