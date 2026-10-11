import { describe, expect, it } from "vitest";
import { anon, login, ownerQuery, photo, staff } from "./helpers.js";

const banner = (over: Record<string, unknown> = {}) => ({
  titleAr: "عروض الجمعة البيضاء", titleEn: "White Friday deals",
  subtitleAr: "خصومات على آيفون", subtitleEn: "Deals on iPhone",
  ctaAr: "تسوّق", ctaEn: "Shop now",
  link: "/?brand=Apple", theme: "ink", startsAt: null, endsAt: null, visible: true, showText: true,
  ...over,
});

describe("home page banners", () => {
  it("shows built-in slides until staff add their own, then only live ones in order", async () => {
    await ownerQuery("DELETE FROM banners");
    const before = (await anon()("GET", "/api/banners")).json;
    expect(before.builtIn).toBe(true);
    expect(before.slides.map((s: any) => s.link)).toContain("/sell/new");

    const admin = await staff("admin");
    const a = (await admin.req("POST", "/api/admin/banners", banner())).json.id;
    const b = (await admin.req("POST", "/api/admin/banners", banner({ titleEn: "Ramadan", link: "/sell/new", theme: "green" }))).json.id;
    // Scheduled for later and hidden ones stay off the store.
    await admin.req("POST", "/api/admin/banners", banner({ titleEn: "Later", startsAt: new Date(Date.now() + 86_400_000).toISOString() }));
    await admin.req("POST", "/api/admin/banners", banner({ titleEn: "Hidden", visible: false }));
    expect((await admin.req("PUT", "/api/admin/banners-order", { ids: [b, a] })).status).toBe(200);

    const live = (await anon()("GET", "/api/banners")).json;
    expect(live.builtIn).toBe(false);
    expect(live.slides.map((s: any) => s.title.en)).toEqual(["Ramadan", "White Friday deals"]);
    expect((await admin.req("GET", "/api/admin/banners")).json.banners).toHaveLength(4);
  });

  it("keeps links inside the store, checks dates, and lets only admins edit", async () => {
    const admin = await staff("admin");
    expect((await admin.req("POST", "/api/admin/banners", banner({ link: "https://evil.example" }))).status).toBe(400);
    expect((await admin.req("POST", "/api/admin/banners", banner({ link: "//evil.example" }))).status).toBe(400);
    expect((await admin.req("POST", "/api/admin/banners", banner({ titleAr: "", titleEn: "" }))).status).toBe(400);
    const now = Date.now();
    expect((await admin.req("POST", "/api/admin/banners", banner({ startsAt: new Date(now).toISOString(), endsAt: new Date(now - 1000).toISOString() }))).status).toBe(400);
    const mod = await staff("moderator");
    expect((await mod.req("POST", "/api/admin/banners", banner())).status).toBe(403);
    expect((await (await login()).req("GET", "/api/admin/banners")).status).toBe(403);
  });

  it("stores a picture per language and serves it to the store", async () => {
    await ownerQuery("DELETE FROM banners");
    const admin = await staff("admin");
    const id = (await admin.req("POST", "/api/admin/banners", banner())).json.id;
    const up = await admin.upload(`/api/admin/banners/${id}/image/ar`, await photo(3));
    expect(up.status).toBe(200);
    const slide = (await anon()("GET", "/api/banners")).json.slides[0];
    expect(slide.image.ar.wide).toMatch(new RegExp(`^/api/banners/${id}/ar/wide\\?v=`));
    expect(slide.image.en).toBeNull();
    const img = await anon()("GET", slide.image.ar.small);
    expect(img.status).toBe(200);
    expect(img.headers["content-type"]).toBe("image/webp");

    expect((await admin.req("DELETE", `/api/admin/banners/${id}/image/ar`)).status).toBe(200);
    expect((await admin.req("PATCH", `/api/admin/banners/${id}`, { visible: false })).status).toBe(200);
    expect((await anon()("GET", "/api/banners")).json.builtIn).toBe(true);
    expect((await admin.req("DELETE", `/api/admin/banners/${id}`)).status).toBe(200);
  });
});
