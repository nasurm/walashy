import { describe, expect, it } from "vitest";
import { anon, login, ownerQuery } from "./helpers.js";
import { libraryPriceCents, syncLibraryPrices } from "../src/lib/device-library.js";

describe("device library", () => {
  it("lists each model's storage options and the maker's colours, in English and Arabic", async () => {
    const r = await anon()("GET", "/api/catalog/devices?category=phone");
    expect(r.status).toBe(200);
    const apple = r.json.brands.find((b: any) => b.brand === "Apple");
    const ip17 = apple.models.find((m: any) => m.model === "iPhone 17");
    expect(ip17.storage).toEqual([256, 512]);
    expect(ip17.colors.map((c: any) => c.en)).toContain("Mist Blue");
    expect(ip17.colors.find((c: any) => c.en === "Sage").ar).toBe("أخضر مريمي");
  });

  it("accepts only colours the model comes in, typed in either language, and stores the maker's English name", async () => {
    const seller = await login();
    const { json } = await seller.req("POST", "/api/listings", { category: "phone", mode: "manual" });
    await seller.req("PATCH", `/api/listings/${json.id}`, { specs: { brand: "Apple", model: "iPhone 17", storage: "256 GB" } });

    const wrong = await seller.req("PATCH", `/api/listings/${json.id}`, { specs: { color: "Rose Gold" } });
    expect(wrong.status).toBe(400);
    expect(wrong.json.error.message).toContain("Lavender");

    const ok = await seller.req("PATCH", `/api/listings/${json.id}`, { specs: { color: "أزرق ضبابي" } });
    expect(ok.status).toBe(200);
    expect(ok.json.specs.color.value).toBe("Mist Blue");

    // A model the library doesn't know takes any colour.
    await seller.req("PATCH", `/api/listings/${json.id}`, { specs: { model: "Phone That Isn't Listed" } });
    expect((await seller.req("PATCH", `/api/listings/${json.id}`, { specs: { color: "Rose Gold" } })).status).toBe(200);
  });

  it("sets new prices from the library but never overwrites a price staff set", async () => {
    expect(libraryPriceCents("phone", "apple", "IPHONE 17", 256)).toBe(429_900);
    expect(libraryPriceCents("phone", "Apple", "iPhone 13", 128)).toBeNull(); // no longer sold new
    const slug = `phone:apple:iphone-17:256gb`;
    const staffSlug = `phone:apple:iphone-17:512gb`;
    await ownerQuery("INSERT INTO products (category, brand, model, storage_gb, slug) VALUES ('phone', 'Apple', 'iPhone 17', 256, $1) ON CONFLICT (slug) DO UPDATE SET new_price_cents = NULL, new_price_by_staff = false", [slug]);
    await ownerQuery("INSERT INTO products (category, brand, model, storage_gb, slug, new_price_cents, new_price_by_staff) VALUES ('phone', 'Apple', 'iPhone 17', 512, $1, 123400, true) ON CONFLICT (slug) DO UPDATE SET new_price_cents = 123400, new_price_by_staff = true", [staffSlug]);
    await syncLibraryPrices();
    const rows = await ownerQuery("SELECT slug, new_price_cents FROM products WHERE slug = ANY($1)", [[slug, staffSlug]]);
    expect(Object.fromEntries(rows.map((r: any) => [r.slug, r.new_price_cents]))).toEqual({ [slug]: 429_900, [staffSlug]: 123_400 });
  });
});
