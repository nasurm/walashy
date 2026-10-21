import { describe, expect, it } from "vitest";
import { computeGuide, verdict } from "../src/lib/price-guide.js";
import { maintainListings } from "../src/modules/alerts.js";
import { drainJobs } from "../src/worker.js";
import { anon, createPublishedListing, listingRow, login, openDeal, ownerQuery } from "./helpers.js";

const notes = (userId: string, type: string) => ownerQuery("SELECT title, body, link FROM notifications WHERE user_id = $1 AND type = $2", [userId, type]);

describe("seller dashboard and insights", () => {
  it("counts views once per visitor per day, never the seller's own, and shows what needs the seller", async () => {
    const seller = await login();
    const l = await createPublishedListing(seller);
    const visitor = anon();
    expect((await visitor("POST", `/api/listings/${l.id}/track`, { kind: "view" })).json.counted).toBe(true);
    expect((await visitor("POST", `/api/listings/${l.id}/track`, { kind: "view" })).json.counted).toBe(false);
    expect((await anon()("POST", `/api/listings/${l.id}/track`, { kind: "view" })).json.counted).toBe(true);
    expect((await seller.req("POST", `/api/listings/${l.id}/track`, { kind: "view" })).json.counted).toBe(false);
    expect((await listingRow(l.id)).view_count).toBe(2);

    const buyer = await login();
    await openDeal(buyer, l.id, "Still available?");
    await buyer.req("PUT", `/api/favorites/${l.id}`);

    const d = (await seller.req("GET", "/api/seller/dashboard")).json;
    expect(d.totals).toMatchObject({ active: 1, views7d: 2, saves30d: 1, leads30d: 1, deals_open: 1, needsYou: 1 });
    expect(d.needs[0]).toMatchObject({ needs: "reply" });
    expect(d.listings[0]).toMatchObject({ id: l.id, views: 2, saves: 1, leads: 1, openDeals: 1 });

    const ins = (await seller.req("GET", `/api/listings/${l.id}/insights`)).json;
    expect(ins.totals).toMatchObject({ views: 2, saves: 1, chats: 1, leads: 1 });
    expect(ins.series).toHaveLength(14);
    expect(ins.tips.map((t: any) => t.code)).toEqual(expect.arrayContaining(["more_photos", "describe", "enable_whatsapp"]));
    expect(ins.market.rank).toMatchObject({ position: 1 });
    expect((await buyer.req("GET", `/api/listings/${l.id}/insights`)).status).toBe(404);
  });

  it("bumps a listing to the top once a day", async () => {
    const seller = await login();
    const tag = `bump${Date.now().toString(36)}`;
    const older = await createPublishedListing(seller, { model: `iPhone 12 ${tag}` });
    await createPublishedListing(seller, { model: `iPhone 12 ${tag}` });
    expect((await seller.req("POST", `/api/listings/${older.id}/bump`)).status).toBe(429); // just published
    await ownerQuery("UPDATE listings SET published_at = now() - interval '25 hours' WHERE id = $1", [older.id]);
    const r = await seller.req("POST", `/api/listings/${older.id}/bump`);
    expect(r.status).toBe(200);
    expect(new Date(r.json.expiresAt).getTime()).toBeGreaterThan(Date.now() + 29 * 86_400_000);
    const search = (await anon()("GET", `/api/catalog/search?q=${tag}&sort=newest`)).json;
    expect(search.results[0].id).toBe(older.id);
    expect((await seller.req("POST", `/api/listings/${older.id}/bump`)).status).toBe(429);
  });

  it("marks units sold outside Walashy", async () => {
    const seller = await login();
    const l = await createPublishedListing(seller, { quantity: 3 });
    expect((await seller.req("POST", `/api/listings/${l.id}/sold-elsewhere`, { quantity: 4 })).status).toBe(400);
    expect((await seller.req("POST", `/api/listings/${l.id}/sold-elsewhere`, { quantity: 2 })).json).toMatchObject({ status: "active", quantityAvailable: 1 });
    expect((await seller.req("POST", `/api/listings/${l.id}/sold-elsewhere`, { quantity: 1 })).json).toMatchObject({ status: "sold_out", quantityAvailable: 0 });
  });

  it("expires stale listings with a reminder first, and renews them for free", async () => {
    const seller = await login();
    const l = await createPublishedListing(seller);
    await ownerQuery("UPDATE listings SET expires_at = now() + interval '2 days' WHERE id = $1", [l.id]);
    await maintainListings();
    expect((await notes(seller.id, "listing.expiring")).length).toBe(1);
    await maintainListings();
    expect((await notes(seller.id, "listing.expiring")).length).toBe(1); // reminded once

    await ownerQuery("UPDATE listings SET expires_at = now() - interval '1 minute' WHERE id = $1", [l.id]);
    await maintainListings();
    expect((await listingRow(l.id)).status).toBe("expired");
    expect((await anon()("GET", `/api/catalog/listings/${l.id}`)).status).toBe(404);
    expect((await notes(seller.id, "listing.expired")).length).toBe(1);

    expect((await seller.req("POST", `/api/listings/${l.id}/resume`)).json.status).toBe("active");
    expect(new Date((await listingRow(l.id)).expires_at).getTime()).toBeGreaterThan(Date.now() + 29 * 86_400_000);
  });
});

describe("alerts", () => {
  it("tells people who saved a phone when its price drops, and shows the old price", async () => {
    const seller = await login();
    const fan = await login();
    const l = await createPublishedListing(seller, { price: 200_000 });
    await fan.req("PUT", `/api/favorites/${l.id}`);
    await seller.req("PATCH", `/api/listings/${l.id}`, { priceCents: 180_000 });
    await drainJobs();
    const n = await notes(fan.id, "alert.price_drop");
    expect(n).toHaveLength(1);
    expect(n[0].link).toBe(`/l/${l.id}`);
    expect((await anon()("GET", `/api/catalog/listings/${l.id}`)).json.wasCents).toBe(200_000);
    expect((await fan.req("GET", "/api/favorites")).json.favorites[0].wasCents).toBe(200_000);
    // A price rise isn't a drop: no "was" price, no alert.
    await seller.req("PATCH", `/api/listings/${l.id}`, { priceCents: 210_000 });
    await drainJobs();
    expect(await notes(fan.id, "alert.price_drop")).toHaveLength(1);
    expect((await anon()("GET", `/api/catalog/listings/${l.id}`)).json.wasCents).toBeNull();
    // Raising it and dropping straight back isn't a price drop either.
    await seller.req("PATCH", `/api/listings/${l.id}`, { priceCents: 150_000 });
    await drainJobs();
    expect(await notes(fan.id, "alert.price_drop")).toHaveLength(1);
    expect((await anon()("GET", `/api/catalog/listings/${l.id}`)).json.wasCents).toBeNull();
  });

  it("alerts saved searches when a matching phone is first listed", async () => {
    const tag = `ss${Date.now().toString(36)}`;
    const buyer = await login();
    const seller = await login();
    expect((await buyer.req("POST", "/api/saved-searches", { label: "x", query: {} })).status).toBe(400);
    const saved = await buyer.req("POST", "/api/saved-searches", { label: `Pixel ${tag}`, query: { q: `pixel ${tag}`, maxPrice: 150_000 } });
    expect(saved.status).toBe(200);
    expect((await buyer.req("POST", "/api/saved-searches", { label: "dup", query: { q: `pixel ${tag}`, maxPrice: 150_000 } })).json.existing).toBe(true);
    // The seller's own saved search never alerts them about their own listing.
    await seller.req("POST", "/api/saved-searches", { label: "mine", query: { q: `pixel ${tag}` } });

    await createPublishedListing(seller, { brand: "Google", model: `Pixel 8 ${tag}`, price: 200_000 }); // too expensive
    await createPublishedListing(seller, { brand: "Google", model: `Pixel 8 ${tag}`, price: 140_000 });
    await drainJobs();
    const n = await notes(buyer.id, "alert.search");
    expect(n).toHaveLength(1);
    expect(n[0].body).toContain(`Pixel ${tag}`);
    expect(await notes(seller.id, "alert.search")).toHaveLength(0);

    const list = (await buyer.req("GET", "/api/saved-searches")).json.searches;
    expect(list[0].lastAlertAt).toBeTruthy();
    expect((await buyer.req("PATCH", `/api/saved-searches/${saved.json.id}`, { alerts: false })).status).toBe(200);
    expect((await seller.req("DELETE", `/api/saved-searches/${saved.json.id}`)).status).toBe(200); // not theirs: no-op
    expect((await buyer.req("GET", "/api/saved-searches")).json.searches).toHaveLength(1);
  });
});

describe("price guide", () => {
  const s = (cents: number, condition = "good", weight = 1) => ({ cents, condition, weight });

  it("reads the middle of the market, adjusted for condition, with completed deals counting double", () => {
    const g = computeGuide([s(150_000), s(160_000), s(170_000), s(180_000), s(140_000, "good", 2)], "good", null)!;
    expect(g.basis).toEqual({ listings: 4, deals: 1, newPrice: false });
    expect(g.typicalCents).toBe(150_000);
    expect(g.lowCents).toBeLessThanOrEqual(g.typicalCents);
    expect(g.highCents).toBeGreaterThan(g.typicalCents);
    // The same market, seen for a like-new phone, sits higher.
    expect(computeGuide([s(150_000), s(160_000), s(170_000)], "like_new", null)!.typicalCents).toBeGreaterThan(160_000);
  });

  it("falls back to the new price with low confidence and gives no verdict on it", () => {
    const g = computeGuide([], "good", 300_000)!;
    expect(g.confidence).toBe("low");
    expect(g.typicalCents).toBe(192_000);
    expect(verdict(100_000, g)).toBeNull();
    expect(computeGuide([], "good", null)).toBeNull();
  });

  it("calls a price great, fair or high against the band", () => {
    const g = computeGuide([s(150_000), s(160_000), s(170_000), s(180_000)], "good", null)!;
    expect(verdict(g.lowCents, g)).toBe("great");
    expect(verdict(g.typicalCents, g)).toBe("fair");
    expect(verdict(g.highCents + 1000, g)).toBe("high");
  });

  it("shows sellers a guide for what they're listing, and buyers a verdict on cards", async () => {
    const tag = `pg${Date.now().toString(36)}`;
    const sellers = [await login(), await login(), await login(), await login()];
    for (const [i, sel] of sellers.entries()) await createPublishedListing(sel, { model: `iPhone 14 ${tag}`, price: 200_000 + i * 10_000 });
    const me = await login();
    const draft = (await me.req("POST", "/api/listings", { category: "phone", mode: "manual" })).json.id;
    const view = (await me.req("PATCH", `/api/listings/${draft}`, { specs: { brand: "Apple", model: `iPhone 14 ${tag}`, storage: "128 GB" }, condition: "good" })).json;
    expect(view.priceGuide).toMatchObject({ confidence: "medium", basis: { listings: 4 } });
    const cards = (await anon()("GET", `/api/catalog/search?q=${tag}&sort=price`)).json.results;
    expect(cards[0].priceVerdict).toBe("great");
    expect(cards[3].priceVerdict).toBe("high");
  });
});
