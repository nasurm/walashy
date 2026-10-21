import { describe, expect, it } from "vitest";
import { parseImei } from "../src/lib/imei.js";
import { anon, createPublishedListing, login, ownerQuery, staff } from "./helpers.js";

// 490154203237518 is a commonly used valid test IMEI (Luhn-correct).
const IMEI = "490154203237518";

describe("IMEI", () => {
  it("accepts only 15-digit numbers with a correct check digit, in Arabic digits too", () => {
    expect(parseImei(IMEI)).toBe(IMEI);
    expect(parseImei("49-0154 2032 37518")).toBe(IMEI);
    expect(parseImei("٤٩٠١٥٤٢٠٣٢٣٧٥١٨")).toBe(IMEI);
    expect(parseImei("490154203237519")).toBeNull();
    expect(parseImei("12345")).toBeNull();
  });

  it("is stored encrypted, shown to buyers only as recorded, and can't be listed by two sellers", async () => {
    const s1 = await login();
    const l = await createPublishedListing(s1);
    expect((await s1.req("PATCH", `/api/listings/${l.id}`, { imei: "490154203237519" })).status).toBe(400);
    const ok = await s1.req("PATCH", `/api/listings/${l.id}`, { imei: IMEI });
    expect(ok.status).toBe(200);
    expect(ok.json.imeiLast4).toBe("7518");
    const row = (await ownerQuery("SELECT imei_enc, imei_last4 FROM listings WHERE id = $1", [l.id]))[0];
    expect(row.imei_enc).not.toContain(IMEI);

    const pub = await anon()("GET", `/api/catalog/listings/${l.id}`);
    expect(pub.json.imeiRecorded).toBe(true);
    expect(JSON.stringify(pub.json)).not.toContain("7518");

    const s2 = await login();
    const l2 = await createPublishedListing(s2);
    expect((await s2.req("PATCH", `/api/listings/${l2.id}`, { imei: IMEI })).status).toBe(409);
  });
});

describe("registered shops", () => {
  it("checks CR and VAT formats, and shows them on the page only once verified", async () => {
    const shop = await login();
    expect((await shop.req("POST", "/api/me/request-seller-verification", { business: { name: "Tech Corner", crNumber: "123" } })).status).toBe(400);
    expect((await shop.req("POST", "/api/me/request-seller-verification", { business: { name: "Tech Corner", crNumber: "1010123456", vatNumber: "300000000000001" } })).status).toBe(400);
    expect((await shop.req("POST", "/api/me/request-seller-verification", { business: { name: "Tech Corner", crNumber: "١٠١٠١٢٣٤٥٦", vatNumber: "300000000000003" } })).status).toBe(200);
    const me = (await shop.req("GET", "/api/me")).json.user;
    expect((await anon()("GET", `/api/sellers/${me.id}`)).json.business).toBeNull();

    const admin = await staff("admin");
    const queue = (await admin.req("GET", "/api/admin/users?sellerStatus=pending")).json.users;
    expect(queue.find((u: any) => u.id === me.id).cr_number).toBe("1010123456");
    await admin.req("PATCH", `/api/admin/users/${me.id}`, { sellerStatus: "verified", reason: "CR checked on mc.gov.sa" });
    expect((await anon()("GET", `/api/sellers/${me.id}`)).json.business).toEqual({ name: "Tech Corner", crNumber: "1010123456", vatNumber: "300000000000003" });
  });
});
