import { describe, expect, it } from "vitest";
import { anon, createPublishedListing, dealState, login, openDeal, ownerQuery } from "./helpers.js";

describe("your data", () => {
  it("downloads a copy of the account's data", async () => {
    const u = await login();
    const l = await createPublishedListing(u);
    const buyer = await login();
    await openDeal(buyer, l.id, "Still available?");
    const r = await u.req("GET", "/api/me/export");
    expect(r.status).toBe(200);
    expect(r.headers["content-disposition"]).toContain("attachment");
    expect(r.json.account.phone).toBe(u.phone);
    expect(r.json.listings).toHaveLength(1);
    expect(r.json.dealsAsSeller).toHaveLength(1);
    expect((await buyer.req("GET", "/api/me/export")).json.dealsAsBuyer).toHaveLength(1);
  });

  it("won't delete while a deal is reserved, cancels open ones, then anonymises the account and takes its listings down", async () => {
    const seller = await login();
    const buyer = await login();
    const other = await login();
    const l = await createPublishedListing(seller, { quantity: 2 });
    const reserved = await openDeal(buyer, l.id, "I'll take one");
    expect((await seller.req("POST", `/api/conversations/${reserved}/reserve`)).status).toBe(200);
    const open = await openDeal(other, l.id, "Is the other one still free?");

    expect((await seller.req("GET", "/api/me/delete-check")).json).toEqual({ reservedDeals: 1, openDeals: 1 });
    expect((await seller.req("POST", "/api/me/delete", { confirm: "DELETE" })).status).toBe(409);

    // The reserved deal completes; the open one is still being talked about.
    await seller.req("POST", `/api/conversations/${reserved}/confirm`, { confirm: true });
    await buyer.req("POST", `/api/conversations/${reserved}/confirm`, { confirm: true });

    expect((await seller.req("POST", "/api/me/delete", { confirm: "yes" })).status).toBe(400);
    const del = await seller.req("POST", "/api/me/delete", { confirm: "DELETE" });
    expect(del.status).toBe(200);

    const row = (await ownerQuery("SELECT status, display_name, phone_hash, phone_enc, email_enc FROM users WHERE id = (SELECT seller_id FROM listings WHERE id = $1)", [l.id]))[0];
    expect(row).toMatchObject({ status: "deleted", display_name: "Deleted user", phone_hash: null, phone_enc: null });
    expect((await anon()("GET", `/api/catalog/listings/${l.id}`)).status).toBe(404);
    // The session is gone; the open deal was cancelled for the other buyer; the completed one stays on record.
    expect((await seller.req("GET", "/api/me")).json.user ?? null).toBeNull();
    expect((await dealState(other, open)).deal.status).toBe("cancelled");
    expect((await dealState(buyer, reserved)).deal.status).toBe("completed");
    expect((await buyer.req("GET", `/api/conversations/${reserved}/receipt`)).status).toBe(200);
  });
});
