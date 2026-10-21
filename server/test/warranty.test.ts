import { describe, expect, it } from "vitest";
import { anon, createPublishedListing, login } from "./helpers.js";

const inDays = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString().slice(0, 10);

describe("warranty", () => {
  it("records a maker's or seller's warranty, shows it, and filters by it", async () => {
    const s = await login();
    const a = await createPublishedListing(s, { model: "iPhone 14" });
    const b = await createPublishedListing(s, { model: "iPhone 14" });
    expect((await s.req("PATCH", `/api/listings/${a.id}`, { warranty: { type: "manufacturer", until: inDays(-1) } })).status).toBe(400);
    expect((await s.req("PATCH", `/api/listings/${a.id}`, { warranty: { type: "manufacturer", until: inDays(200) } })).status).toBe(200);
    expect((await s.req("PATCH", `/api/listings/${b.id}`, { warranty: { type: "seller", months: 3 } })).status).toBe(200);

    expect((await anon()("GET", `/api/catalog/listings/${a.id}`)).json.warranty).toEqual({ type: "manufacturer", until: inDays(200), months: null });
    const sellerId = (await s.req("GET", "/api/me")).json.user.id;
    const all = (await anon()("GET", `/api/catalog/search?sellerId=${sellerId}`)).json.total;
    expect(all).toBe(2);
    await s.req("PATCH", `/api/listings/${b.id}`, { warranty: { type: "none" } });
    const withW = (await anon()("GET", `/api/catalog/search?sellerId=${sellerId}&warranty=1`)).json;
    expect(withW.results.map((r: any) => r.id)).toEqual([a.id]);
  });
});

describe("colour filter", () => {
  it("lists the colours on sale with the maker's swatch and narrows by colour", async () => {
    const s = await login();
    const a = await createPublishedListing(s, { model: "iPhone 13" });
    const b = await createPublishedListing(s, { model: "iPhone 13" });
    await s.req("PATCH", `/api/listings/${a.id}`, { specs: { color: "Pink" } });
    await s.req("PATCH", `/api/listings/${b.id}`, { specs: { color: "أخضر" } });
    const sellerId = (await s.req("GET", "/api/me")).json.user.id;
    const r = (await anon()("GET", `/api/catalog/search?sellerId=${sellerId}&color=pink`)).json;
    expect(r.results.map((x: any) => x.id)).toEqual([a.id]);
    const green = r.facets.colors.find((c: any) => c.name === "Green");
    expect(green).toMatchObject({ count: 1, ar: "أخضر" });
    expect(green.hex).toMatch(/^#/);
  });
});
