import { describe, expect, it } from "vitest";
import { anon, createPublishedListing, login, staff } from "./helpers.js";

describe("search", () => {
  it("understands plain language in English and Arabic and quotes totals", async () => {
    const seller = await login();
    const tag = `Zq${Date.now() % 100000}`;
    await createPublishedListing(seller, { brand: "Apple", model: `iPhone 13 ${tag}`, price: 38000, quantity: 12, condition: "like_new", deliveryFee: 1500 });
    await createPublishedListing(seller, { brand: "Apple", model: `iPhone 13 ${tag}`, price: 45000, quantity: 1 });
    await createPublishedListing(seller, { brand: "Apple", model: `iPhone 13 ${tag}`, price: 30000, quantity: 3, condition: "fair" });

    const en = (await anon()("GET", `/api/catalog/search?q=${encodeURIComponent(`10 iphone 13 ${tag} under 400 good condition delivery`)}`)).json;
    expect(en.filters).toMatchObject({ quantity: 10, maxPriceCents: 40000, minCondition: "good", delivery: "delivery", category: "phone" });
    expect(en.results).toHaveLength(1);
    expect(en.results[0].quote).toEqual({ quantity: 10, subtotalCents: 380000, deliveryFeeCents: 1500, totalCents: 381500, fulfillment: "delivery" });

    const ar = (await anon()("GET", `/api/catalog/search?q=${encodeURIComponent(`١٠ ايفون ١٣ ${tag} أقل من ٤٠٠ حالة جيدة توصيل`)}`)).json;
    expect(ar.filters).toMatchObject({ quantity: 10, maxPriceCents: 40000, minCondition: "good", delivery: "delivery" });
    expect(ar.results.map((r: any) => r.id)).toEqual(en.results.map((r: any) => r.id));

    // Public catalog responses are cacheable and contain no private data.
    const res = await anon()("GET", `/api/catalog/search?q=${tag}`);
    expect(res.headers["cache-control"]).toMatch(/public/);
    expect(JSON.stringify(res.json)).not.toContain(seller.phone.slice(-7));
  });

  it("lists everything for an empty search (the home page)", async () => {
    const seller = await login();
    await createPublishedListing(seller);
    for (const sort of ["best", "price", "newest"]) {
      const r = await anon()("GET", `/api/catalog/search?q=&sort=${sort}`);
      expect(r.status).toBe(200);
      expect(r.json.results.length).toBeGreaterThan(0);
    }
  });

  it("filters by brand and keeps sellers' unknown brands out of the tabs until staff show them", async () => {
    const seller = await login();
    const tag = `b${Date.now().toString(36)}`;
    await createPublishedListing(seller, { brand: "Apple", model: `iPhone 15 ${tag}`, quantity: 1 });
    await createPublishedListing(seller, { brand: `Brand${tag}`, model: `Phone ${tag}`, quantity: 1 });
    const r = (await anon()("GET", `/api/catalog/search?q=${tag}&brand=Brand${tag}`)).json;
    expect(r.results.map((x: any) => x.brand)).toEqual([`Brand${tag}`]);
    expect(r.facets.brands.some((b: any) => b.brand === `Brand${tag}`)).toBe(false);
    expect(r.facets.storages[0]).toMatchObject({ gb: 128 });
  });

  it("narrows a brand by series and version, following the catalog's grouping", async () => {
    const seller = await login();
    const tag = `M${Date.now().toString(36)}`;
    for (const model of [`${tag} 16`, `${tag} 16 Pro`, `${tag} 16 Pro Max`, `${tag} 15 Pro Max`])
      await createPublishedListing(seller, { brand: "Apple", model, quantity: 1 });
    const search = async (qs: string) => (await anon()("GET", `/api/catalog/search?q=${tag}&brand=Apple${qs}`)).json;

    const series = await search(`&series=${encodeURIComponent(`${tag} 16`)}`);
    expect(series.results.map((r: any) => r.model).sort()).toEqual([`${tag} 16`, `${tag} 16 Pro`, `${tag} 16 Pro Max`]);

    const version = await search(`&series=${encodeURIComponent(`${tag} 16`)}&model=${encodeURIComponent(`${tag} 16 Pro Max`)}`);
    expect(version.results.map((r: any) => r.model)).toEqual([`${tag} 16 Pro Max`]);
  });

  it("says laptops are coming soon instead of showing phones for a laptop search", async () => {
    const r = (await anon()("GET", `/api/catalog/search?q=${encodeURIComponent("لابتوب")}`)).json;
    expect(r.notice).toBe("laptops_soon");
    expect(r.results).toHaveLength(0);
  });

  it("keeps private endpoints out of shared caches", async () => {
    const u = await login();
    const r = await u.req("GET", "/api/conversations");
    expect(r.headers["cache-control"]).toBe("private, no-store");
  });
});

describe("favourites", () => {
  it("saves and lists favourites per user", async () => {
    const seller = await login();
    const u = await login();
    const l = await createPublishedListing(seller);
    await u.req("PUT", `/api/favorites/${l.id}`);
    expect((await u.req("GET", "/api/favorites")).json.favorites.map((f: any) => f.id)).toEqual([l.id]);
    expect((await u.req("GET", `/api/catalog/listings/${l.id}/me`)).json.favorite).toBe(true);
    expect((await seller.req("GET", "/api/favorites")).json.favorites).toEqual([]);
  });
});

describe("chat", () => {
  it("connects buyer and seller with listing context and hides phone numbers", async () => {
    const seller = await login();
    const buyer = await login();
    const outsider = await login();
    const l = await createPublishedListing(seller);
    const c = (await buyer.req("POST", "/api/conversations", { listingId: l.id })).json;
    expect((await seller.req("POST", "/api/conversations", { listingId: l.id })).status).toBe(400); // own listing

    const m1 = await buyer.req("POST", `/api/conversations/${c.id}/messages`, { body: "Is it still available? Call me on +20 101 234 5678" });
    expect(m1.json.masked).toBe(true);
    expect(m1.json.body).not.toContain("234 5678");
    const m2 = await buyer.req("POST", `/api/conversations/${c.id}/messages`, { body: "رقمي ٠١٠١٢٣٤٥٦٧٨ أو email me@test.com" });
    expect(m2.json.body).not.toMatch(/٠١٠١٢٣٤٥٦٧٨|01012345678|me@test\.com/);
    const m3 = await buyer.req("POST", `/api/conversations/${c.id}/messages`, { body: "Would you take 350 for the 128 GB one from 2021?" });
    expect(m3.json.masked).toBe(false);

    const thread = (await seller.req("GET", `/api/conversations/${c.id}/messages`)).json;
    expect(thread.conversation.listingTitle).toBe("Apple iPhone 13, 128 GB");
    expect(thread.conversation.role).toBe("seller");
    expect(thread.messages).toHaveLength(3);
    const inbox = (await seller.req("GET", "/api/conversations")).json.conversations;
    expect(inbox[0].otherName).toMatch(/^Member \d{4}$/);
    expect(JSON.stringify(inbox)).not.toContain(buyer.phone.slice(1));

    // Outsiders can neither read nor write.
    expect((await outsider.req("GET", `/api/conversations/${c.id}/messages`)).status).toBe(404);
    expect((await outsider.req("POST", `/api/conversations/${c.id}/messages`, { body: "hi" })).status).toBe(404);
    // The seller got an in-app notification.
    expect((await seller.req("GET", "/api/notifications")).json.notifications[0].type).toBe("chat.message");
  });

  it("rate-limits chat", async () => {
    const seller = await login();
    const buyer = await login();
    const l = await createPublishedListing(seller);
    const c = (await buyer.req("POST", "/api/conversations", { listingId: l.id })).json;
    let last = 0;
    for (let i = 0; i < 21; i++) last = (await buyer.req("POST", `/api/conversations/${c.id}/messages`, { body: `msg ${i}` })).status;
    expect(last).toBe(429);
  });

  it("writes notifications in the recipient's language", async () => {
    const seller = await login(undefined, { locale: "ar" });
    const buyer = await login();
    const l = await createPublishedListing(seller);
    const c = (await buyer.req("POST", "/api/conversations", { listingId: l.id })).json;
    await buyer.req("POST", `/api/conversations/${c.id}/messages`, { body: "Hello" });
    expect((await seller.req("GET", "/api/notifications")).json.notifications[0].title).toMatch(/^رسالة جديدة من/);
  });
});

describe("reports and moderation", () => {
  it("lets users report and moderators remove a listing, with an audit trail", async () => {
    const seller = await login();
    const reporter = await login();
    const mod = await staff("moderator");
    const admin = await staff("admin");
    const l = await createPublishedListing(seller);
    expect((await reporter.req("POST", "/api/reports", { targetType: "listing", targetId: l.id, reason: "stolen", details: "Same photos as a stolen phone post" })).status).toBe(200);

    const reports = (await mod.req("GET", "/api/admin/reports")).json.reports;
    const rep = reports.find((r: any) => r.target_id === l.id);
    expect(rep.reason).toBe("stolen");
    expect((await mod.req("POST", `/api/admin/listings/${l.id}/moderate`, { action: "remove", note: "Matches a stolen device report" })).status).toBe(200);
    expect((await mod.req("POST", `/api/admin/reports/${rep.id}/resolve`, { status: "actioned", resolution: "Listing removed" })).status).toBe(200);
    expect((await anon()("GET", `/api/catalog/listings/${l.id}`)).status).toBe(404);
    expect((await seller.req("GET", "/api/notifications")).json.notifications.some((n: any) => n.type === "listing.removed")).toBe(true);

    // Moderators can't read the audit log; admins can, and the action is there.
    expect((await mod.req("GET", "/api/admin/audit")).status).toBe(403);
    const audit = (await admin.req("GET", "/api/admin/audit")).json.entries;
    expect(audit.some((e: any) => e.action === "admin.listing.remove" && e.target_id === l.id && e.actor_type === "staff")).toBe(true);
  });
});
