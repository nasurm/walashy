import { describe, expect, it } from "vitest";
import { anon, createPublishedListing, login, staff } from "./helpers.js";

type Node = { id: string; name: string; labelEn: string; labelAr: string; visible: boolean; needsReview: boolean };
type Tree = { key: string; visible: boolean; brands: (Node & { series: (Node & { models: Node[] })[] })[] }[];

const tree = async (admin: Awaited<ReturnType<typeof staff>>) => (await admin.req("GET", "/api/admin/catalog")).json.tree as Tree;
const brandOf = (t: Tree, name: string) => t.find((c) => c.key === "phone")!.brands.find((b) => b.name === name)!;

describe("store catalog", () => {
  it("adds a seller's unknown phone hidden for review, then shows it once staff approve", async () => {
    const seller = await login();
    const admin = await staff("admin");
    const tag = `c${Date.now().toString(36)}`;
    const brand = `Br${tag}`;
    await createPublishedListing(seller, { brand, model: `X${tag} 7 Pro`, quantity: 1 });

    const b = brandOf(await tree(admin), brand);
    expect(b).toMatchObject({ visible: false, needsReview: true });
    expect(b.series[0]).toMatchObject({ name: `X${tag} 7`, visible: false, needsReview: true });
    expect(b.series[0]!.models[0]).toMatchObject({ name: `X${tag} 7 Pro`, needsReview: true });
    expect((await admin.req("GET", "/api/admin/overview")).json.counts.catalog_review).toBeGreaterThanOrEqual(3);

    // Hidden entries lose their tab, but the listing stays on sale and filterable.
    const before = (await anon()("GET", `/api/catalog/search?q=${tag}`)).json;
    expect(before.results).toHaveLength(1);
    expect(before.facets.brands.some((x: any) => x.brand === brand)).toBe(false);

    for (const [level, id] of [["brands", b.id], ["series", b.series[0]!.id], ["models", b.series[0]!.models[0]!.id]] as const)
      expect((await admin.req("PATCH", `/api/admin/catalog/${level}/${id}`, { visible: true })).status).toBe(200);
    expect((await admin.req("PATCH", `/api/admin/catalog/brands/${b.id}`, { labelAr: "ماركة" })).status).toBe(200);

    const after = (await anon()("GET", `/api/catalog/search?q=${tag}`)).json;
    expect(after.facets.brands.find((x: any) => x.brand === brand)).toMatchObject({ labelEn: brand, labelAr: "ماركة" });
    const series = after.facets.models.find((x: any) => x.brand === brand).series;
    expect(series).toEqual([{ series: `X${tag} 7`, labelEn: `X${tag} 7`, labelAr: `X${tag} 7`, models: [{ model: `X${tag} 7 Pro`, labelEn: `X${tag} 7 Pro`, labelAr: `X${tag} 7 Pro` }] }]);
    expect(brandOf(await tree(admin), brand).needsReview).toBe(false);
  });

  it("lets admins add, order, move, merge and delete, and keeps others to reading", async () => {
    const seller = await login();
    const admin = await staff("admin");
    const mod = await staff("moderator");
    const tag = `o${Date.now().toString(36)}`;
    const brand = `Br${tag}`;
    await createPublishedListing(seller, { brand, model: `Y${tag} 5`, quantity: 1 });
    await createPublishedListing(seller, { brand, model: `y${tag} 5 pro`, quantity: 1 });
    let b = brandOf(await tree(admin), brand);

    expect((await mod.req("GET", "/api/admin/catalog")).status).toBe(200);
    expect((await mod.req("PATCH", `/api/admin/catalog/brands/${b.id}`, { visible: true })).status).toBe(403);

    // A new series; the two existing ones swap places; a model moves into the new series.
    const added = await admin.req("POST", "/api/admin/catalog/series", { parentId: b.id, name: `Y${tag} Fold`, labelAr: "فولد" });
    expect(added.status).toBe(200);
    expect((await admin.req("POST", "/api/admin/catalog/series", { parentId: b.id, name: `y${tag} fold` })).status).toBe(409);
    b = brandOf(await tree(admin), brand);
    const ids = b.series.map((s) => s.id).reverse();
    expect((await admin.req("PUT", "/api/admin/catalog/series/order", { ids })).status).toBe(200);
    expect(brandOf(await tree(admin), brand).series.map((s) => s.id)).toEqual(ids);

    const [plain, pro] = b.series.find((s) => s.name === `Y${tag} 5`)!.models;
    expect(pro!.name).toBe(`y${tag} 5 pro`); // the seller's spelling, kept as typed
    expect((await admin.req("PATCH", `/api/admin/catalog/models/${plain!.id}`, { parentId: added.json.id })).status).toBe(200);
    const fold = await anon()("GET", `/api/catalog/search?q=${tag}&brand=${brand}&series=${encodeURIComponent(`Y${tag} Fold`)}`);
    expect(fold.json.results.map((r: any) => r.model)).toEqual([`Y${tag} 5`]);

    // Listings block deletion; merging moves them and removes the duplicate.
    expect((await admin.req("DELETE", `/api/admin/catalog/models/${pro!.id}`)).status).toBe(409);
    expect((await admin.req("DELETE", `/api/admin/catalog/brands/${b.id}`)).status).toBe(409);
    expect((await admin.req("POST", `/api/admin/catalog/models/${pro!.id}/merge`, { into: plain!.id })).status).toBe(200);
    const merged = await anon()("GET", `/api/catalog/search?q=${tag}&model=${encodeURIComponent(`Y${tag} 5`)}`);
    expect(merged.json.results).toHaveLength(2);

    // An empty series can go.
    const empty = brandOf(await tree(admin), brand).series.find((s) => s.name === `Y${tag} 5`)!;
    expect(empty.models).toHaveLength(0);
    expect((await admin.req("DELETE", `/api/admin/catalog/series/${empty.id}`)).status).toBe(200);
    const audit = await admin.req("GET", "/api/admin/audit?q=admin.catalog.merged");
    expect(audit.json.entries.some((e: { target_id: string }) => e.target_id === pro!.id)).toBe(true);
  });

  it("opens and closes a whole category for buying and selling", async () => {
    const admin = await staff("admin");
    const seller = await login();
    expect((await seller.req("POST", "/api/listings", { category: "laptop", mode: "manual" })).status).toBe(400);
    expect((await anon()("GET", "/api/catalog/categories")).json.categories.map((c: any) => c.key)).toEqual(["phone"]);
    try {
      expect((await admin.req("PATCH", "/api/admin/catalog/categories/laptop", { visible: true, labelAr: "لابتوبات" })).status).toBe(200);
      const tag = `L${Date.now().toString(36)}`;
      await createPublishedListing(seller, { category: "laptop", brand: "Lenovo", model: `ThinkPad ${tag}` });
      const cats = (await anon()("GET", "/api/catalog/categories")).json.categories;
      expect(cats.map((c: any) => [c.key, c.labelAr])).toEqual([["phone", "الجوالات"], ["laptop", "لابتوبات"]]);
      const laptops = (await anon()("GET", `/api/catalog/search?category=laptop&q=${tag}`)).json;
      expect(laptops.filters.category).toBe("laptop");
      expect(laptops.results).toHaveLength(1);
      expect(laptops.facets.categories).toHaveLength(2);
      // Phones don't show laptops, and "macbook"-style searches land in laptops by themselves.
      expect((await anon()("GET", `/api/catalog/search?category=phone&q=${tag}`)).json.results).toHaveLength(0);
      expect((await anon()("GET", `/api/catalog/search?q=${encodeURIComponent(`laptop ${tag}`)}`)).json.results).toHaveLength(1);
    } finally {
      await admin.req("PATCH", "/api/admin/catalog/categories/laptop", { visible: false, labelAr: "اللابتوبات" });
    }
    expect((await anon()("GET", `/api/catalog/search?q=${encodeURIComponent("لابتوب")}`)).json.notice).toBe("laptops_soon");
  });
});

describe("sell form helpers", () => {
  it("gives a price hint: the new price, and what similar listings ask", async () => {
    const [a, b] = await Promise.all([login(), login()]);
    await createPublishedListing(a, { brand: "Apple", model: "iPhone 17", storage: "512 GB", price: 380000 });
    await createPublishedListing(b, { brand: "Apple", model: "iPhone 17", storage: "512 GB", price: 400000 });
    const r = await anon()("GET", "/api/catalog/price-hint?brand=Apple&model=iPhone%2017&storage=512");
    expect(r.status).toBe(200);
    expect(r.json.newPriceCents).toBe(529900);
    expect(r.json.listings).toMatchObject({ minCents: 380000, maxCents: 400000 });
    expect(r.json.listings.count).toBeGreaterThanOrEqual(2);
    // A storage size nobody lists yet: the new price only.
    expect((await anon()("GET", "/api/catalog/price-hint?brand=Apple&model=iPhone%2017&storage=256")).json).toEqual({ newPriceCents: 429900, listings: null });
    expect((await anon()("GET", "/api/catalog/price-hint?brand=Apple&model=iPhone%2017")).status).toBe(400);
  });

  it("lists new prices per storage in the device library, and the device behind each of my listings", async () => {
    const lib = (await anon()("GET", "/api/catalog/devices?category=phone")).json;
    const iphone17 = lib.brands.find((x: { brand: string }) => x.brand === "Apple").models.find((m: { model: string }) => m.model === "iPhone 17");
    expect(iphone17.newPriceCents).toEqual({ 256: 429900, 512: 529900 });
    const seller = await login();
    await createPublishedListing(seller, { brand: "Apple", model: "iPhone 17", storage: "256 GB" });
    const mine = (await seller.req("GET", "/api/listings/mine")).json.listings;
    expect(mine[0].device).toEqual({ brand: "Apple", model: "iPhone 17" });
  });
});
