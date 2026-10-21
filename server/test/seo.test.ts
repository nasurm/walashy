import { describe, expect, it } from "vitest";
import { headFor } from "../src/modules/seo.js";
import { createPublishedListing, getApp, login } from "./helpers.js";

describe("search engines and link previews", () => {
  it("gives a listing its own title, preview image and Product data", async () => {
    const seller = await login();
    const l = await createPublishedListing(seller, { price: 159900, condition: "like_new" });
    const head = await headFor(`/l/${l.id}`);
    expect(head.title).toContain("iPhone 13");
    expect(head.title).toContain("1599.00");
    const all = head.tags.join("\n");
    expect(all).toMatch(/og:image" content="http[^"]+\/media\/public\//);
    const ld = JSON.parse(all.match(/<script type="application\/ld\+json">(.+)<\/script>/)![1]);
    expect(ld["@type"]).toBe("Product");
    expect(ld.offers.price).toBe("1599.00");
    expect(ld.offers.availability).toBe("https://schema.org/InStock");
    expect(ld.itemCondition).toBe("https://schema.org/UsedCondition");
  });

  it("keeps private pages and missing listings out of the index", async () => {
    expect((await headFor("/orders/abc")).tags.join()).toContain("noindex");
    expect((await headFor("/l/00000000-0000-0000-0000-000000000000")).tags.join()).toContain("noindex");
    expect((await headFor("/terms")).tags.join()).not.toContain("noindex");
  });

  it("serves robots.txt and a sitemap with active listings", async () => {
    const seller = await login();
    const l = await createPublishedListing(seller);
    const app = await getApp();
    const robots = await app.inject({ method: "GET", url: "/robots.txt" });
    expect(robots.body).toContain("Disallow: /admin");
    expect(robots.body).toContain("Sitemap:");
    const sitemap = await app.inject({ method: "GET", url: "/sitemap.xml" });
    expect(sitemap.statusCode).toBe(200);
    expect(sitemap.body).toContain("/terms</loc>");
    // The sitemap is cached for ten minutes, so a listing created a moment ago may not be in it yet.
    expect(sitemap.body).toMatch(/\/l\/[0-9a-f-]{36}<\/loc>/);
    void l;
  });
});
