import { describe, expect, it } from "vitest";
import { createPublishedListing, login, staff } from "./helpers.js";

describe("admin console", () => {
  it("keeps analytics and search behind staff with 2FA", async () => {
    const customer = await login();
    expect((await customer.req("GET", "/api/admin/analytics")).status).toBe(403);
    expect((await customer.req("GET", "/api/admin/search?q=iphone")).status).toBe(403);
  });

  it("returns KPIs for the range and the previous period, a series and breakdowns", async () => {
    const admin = await staff("admin");
    const to = new Date();
    const from = new Date(to.getTime() - 14 * 86_400_000);
    const r = await admin.req("GET", `/api/admin/analytics?from=${from.toISOString()}&to=${to.toISOString()}&interval=day`);
    expect(r.status).toBe(200);
    expect(r.json.range.interval).toBe("day");
    expect(r.json.series.length).toBeGreaterThanOrEqual(14);
    for (const k of ["value_cents", "completed", "deals", "reveals", "views", "new_users", "new_listings"]) {
      expect(r.json.current).toHaveProperty(k);
      expect(r.json.previous).toHaveProperty(k);
    }
    expect(Array.isArray(r.json.inventory)).toBe(true);
    expect(r.json.attention).toHaveProperty("open_reports");
    expect((await admin.req("GET", `/api/admin/analytics?from=${to.toISOString()}&to=${from.toISOString()}`)).status).toBe(400);
  });

  it("finds listings by title, users by name, and a user's full profile", async () => {
    const admin = await staff("admin");
    const seller = await login();
    const tag = `adm${Date.now().toString(36)}`;
    await createPublishedListing(seller, { model: `iPhone 13 ${tag}` });
    const s = await admin.req("GET", `/api/admin/search?q=${tag}`);
    expect(s.json.listings).toHaveLength(1);
    expect(s.json.deals).toHaveLength(0); // plain text never matches deal IDs
    const profile = await admin.req("GET", `/api/admin/users/${seller.id}`);
    expect(profile.status).toBe(200);
    expect(profile.json.listings.length).toBeGreaterThanOrEqual(1);
    expect(profile.json).toHaveProperty("audit");
  });

  it("lets admin or finance set a product's new price, audited; not moderators", async () => {
    const seller = await login();
    const l = await createPublishedListing(seller, { model: `Galaxy S24 p${Date.now().toString(36)}` });
    const admin = await staff("admin");
    const product = (await admin.req("GET", "/api/admin/products")).json.products.find((p: { model: string }) => p.model.includes("Galaxy S24 p"));
    expect(product).toBeTruthy();
    const mod = await staff("moderator");
    expect((await mod.req("PATCH", `/api/admin/products/${product.id}`, { newPriceCents: 399_900 })).status).toBe(403);
    expect((await admin.req("PATCH", `/api/admin/products/${product.id}`, { newPriceCents: 399_900 })).status).toBe(200);
    const after = (await admin.req("GET", "/api/admin/products")).json.products.find((p: { id: string }) => p.id === product.id);
    expect(after.new_price_cents).toBe(399_900);
    const audit = await admin.req("GET", `/api/admin/audit?q=admin.product.new_price`);
    expect(audit.json.entries.some((e: { target_id: string }) => e.target_id === product.id)).toBe(true);
    expect(l.id).toBeTruthy();
  });

  it("removes and restores listings in bulk with a reason", async () => {
    const seller = await login();
    const a = await createPublishedListing(seller);
    const b = await createPublishedListing(seller);
    const mod = await staff("moderator");
    const removed = await mod.req("POST", "/api/admin/listings/bulk", { ids: [a.id, b.id], action: "remove", note: "Duplicate listings" });
    expect(removed.json.changed).toBe(2);
    expect((await mod.req("POST", "/api/admin/listings/bulk", { ids: [a.id], action: "remove", note: "again" })).json.changed).toBe(0);
    expect((await mod.req("POST", "/api/admin/listings/bulk", { ids: [a.id], action: "remove", note: "x" })).status).toBe(400);
    const restored = await mod.req("POST", "/api/admin/listings/bulk", { ids: [a.id, b.id], action: "restore", note: "Reviewed, fine" });
    expect(restored.json.changed).toBe(2);
    const support = await staff("support");
    expect((await support.req("POST", "/api/admin/listings/bulk", { ids: [a.id], action: "remove", note: "nope" })).status).toBe(403);
  });
});
