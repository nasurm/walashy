import { randomInt } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { SplLookup } from "../src/adapters/address/index.js";
import { checkSaudiIban } from "../src/lib/iban.js";
import { anon, login, ownerQuery, reauth } from "./helpers.js";

const VALID_IBAN = "SA03 8000 0000 6080 1016 7519"; // Al Rajhi (80), the bank's published example
const address = {
  recipient: "Sara Alqahtani",
  city: "الرياض",
  district: "Al Olaya",
  street: "Olaya Street",
  buildingNo: "٢٩٢٩", // Arabic-Indic digits are accepted
  postalCode: "12211",
  additionalNo: "7788",
  shortCode: "rrrd2929",
  notes: "Gate 2",
};

describe("profile", () => {
  it("keeps contact details out of the public name and stores the city canonically", async () => {
    const c = await login();
    expect((await c.req("PATCH", "/api/me", { displayName: "Call me 0501234567" })).status).toBe(400);
    expect((await c.req("PATCH", "/api/me", { displayName: "x" })).status).toBe(400);
    expect((await c.req("PATCH", "/api/me", { city: "Atlantis" })).status).toBe(400);
    expect((await c.req("PATCH", "/api/me", { displayName: "  Sara   Store ", city: "الرياض" })).status).toBe(200);
    const me = (await c.req("GET", "/api/me")).json.user;
    expect(me.displayName).toBe("Sara Store");
    expect(me.city).toBe("Riyadh");
  });

  it("saves a National Address, normalised, encrypted and private to the owner", async () => {
    const c = await login(undefined, { locale: "ar" }); // signed-in errors follow the account's language
    const bad = await c.req("PUT", "/api/me/address", { ...address, buildingNo: "29" });
    expect(bad.status).toBe(400);
    expect(bad.json.error.message).toContain("4 أرقام");
    const ok = await c.req("PUT", "/api/me/address", address);
    expect(ok.status).toBe(200);
    expect(ok.json.address).toMatchObject({ city: "Riyadh", buildingNo: "2929", shortCode: "RRRD2929" });
    expect((await c.req("GET", "/api/me/profile")).json.address.street).toBe("Olaya Street");
    const [row] = await ownerQuery("SELECT address_enc FROM users WHERE id = $1", [c.id]);
    expect(row.address_enc).not.toContain("Olaya");
    expect((await anon()("GET", "/api/me/profile")).status).toBe(401);
    await c.req("DELETE", "/api/me/address");
    expect((await c.req("GET", "/api/me/profile")).json.address).toBeNull();
  });

  it("accepts only a valid Saudi IBAN and never returns it in full", async () => {
    expect(checkSaudiIban(VALID_IBAN).ok).toBe(true);
    const c = await login();
    await reauth(c.req);
    const typo = VALID_IBAN.replace("7519", "7591");
    expect((await c.req("PUT", "/api/me/payout", { holderName: "Sara Alqahtani", iban: typo, confirm: true })).json.error.message).toMatch(/doesn't add up/);
    expect((await c.req("PUT", "/api/me/payout", { holderName: "Sara", iban: VALID_IBAN, confirm: true })).status).toBe(400);
    const ok = await c.req("PUT", "/api/me/payout", { holderName: "Sara Alqahtani", iban: VALID_IBAN.toLowerCase(), confirm: true });
    expect(ok.status).toBe(200);
    const p = (await c.req("GET", "/api/me/profile")).json.payout;
    expect(p).toEqual({ holderName: "Sara Alqahtani", bankCode: "80", ibanLast4: "7519" });
    expect(JSON.stringify(p)).not.toContain("608010");
  });

  it("adds a verified e-mail to a phone account, and won't take one owned by someone else", async () => {
    const c = await login();
    await reauth(c.req);
    const email = `p${randomInt(0, 1e9)}@example.com`;
    const sent = await c.req("POST", "/api/me/contact/email/send", { email });
    expect(sent.status).toBe(200);
    expect((await c.req("POST", "/api/me/contact/email/verify", { challengeId: sent.json.challengeId, email, code: sent.json.devCode })).status).toBe(200);
    expect((await c.req("GET", "/api/me")).json.user.email).toBe(email);

    // The e-mail now signs in to the same account.
    const call = anon();
    const s2 = await call("POST", "/api/auth/email/send", { email });
    const v2 = await call("POST", "/api/auth/email/verify", { challengeId: s2.json.challengeId, email, code: s2.json.devCode });
    const cookie = String(v2.headers["set-cookie"]).split(";")[0]!;
    expect((await call("GET", "/api/me", undefined, { cookie })).json.user.id).toBe(c.id);

    // Someone else's address: the reply looks like any other (no account lookups), but no code is sent and none works.
    const other = await login();
    await reauth(other.req);
    const taken = await other.req("POST", "/api/me/contact/email/send", { email });
    expect(taken.status).toBe(200);
    expect(taken.json.devCode).toBeUndefined();
    for (const code of ["000000", "123456"])
      expect((await other.req("POST", "/api/me/contact/email/verify", { challengeId: taken.json.challengeId, email, code })).status).toBe(400);
    expect((await other.req("GET", "/api/me")).json.user.email).toBeNull();
  });

  it("adds a verified mobile number to an account", async () => {
    const c = await login();
    const phone = `+1555${String(randomInt(0, 9_999_999)).padStart(7, "0")}`;
    await reauth(c.req);
    expect((await c.req("POST", "/api/me/contact/phone/send", { phone: c.phone })).status).toBe(400); // already on the account
    // A login() account already has a phone; use a fresh e-mail-only flow instead.
    const call = anon();
    const email = `q${randomInt(0, 1e9)}@example.com`;
    const s = await call("POST", "/api/auth/email/send", { email });
    const v = await call("POST", "/api/auth/email/verify", { challengeId: s.json.challengeId, email, code: s.json.devCode });
    const cookie = String(v.headers["set-cookie"]).split(";")[0]!;
    await reauth((method, url, body) => call(method, url, body, { cookie }));
    const sent = await call("POST", "/api/me/contact/phone/send", { phone }, { cookie });
    expect(sent.status).toBe(200);
    const ok = await call("POST", "/api/me/contact/phone/verify", { challengeId: sent.json.challengeId, phone, code: sent.json.devCode }, { cookie });
    expect(ok.status).toBe(200);
    expect((await call("GET", "/api/me", undefined, { cookie })).json.user.phone).toBe(`•••• ${phone.slice(-4)}`);
  });
});

describe("National Address lookup", () => {
  it("asks SPL for the short address with the key in a header and maps the reply", async () => {
    const seen: { url?: string; key?: string } = {};
    const server = createServer((req, res) => {
      seen.url = req.url;
      seen.key = String(req.headers.api_key);
      const known = req.url?.includes("shortaddress=RRRD2929");
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        Addresses: known
          ? [{ BuildingNumber: "2929", Street: "طريق الملك فهد", District: "العليا", City: "الرياض", PostCode: "12211", AdditionalNumber: "7788" }]
          : [],
      }));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as AddressInfo;
    try {
      const spl = new SplLookup(`http://127.0.0.1:${port}/NationalAddress/`, "test-key");
      const r = await spl.lookup("RRRD2929", "ar");
      expect(seen.url).toMatch(/^\/NationalAddress\/NationalAddressByShortAddress\/NationalAddressByShortAddress\?shortaddress=RRRD2929&language=A&format=json$/);
      expect(seen.key).toBe("test-key");
      expect(r).toEqual({ found: true, address: { shortCode: "RRRD2929", city: "Riyadh", district: "العليا", street: "طريق الملك فهد", buildingNo: "2929", postalCode: "12211", additionalNo: "7788" } });
      expect(await spl.lookup("ABCD1234", "en")).toEqual({ found: false, reason: "not_found" });
    } finally {
      server.close();
    }
  });

  it("validates the code and falls back to manual entry when lookup isn't configured", async () => {
    const c = await login();
    expect((await c.req("GET", "/api/address/lookup?code=RRR29")).status).toBe(400);
    expect((await c.req("GET", "/api/address/lookup?code=rrrd٢٩٢٩")).json).toEqual({ found: false, reason: "unavailable" });
    expect((await anon()("GET", "/api/address/lookup?code=RRRD2929")).status).toBe(401);
  });

  it("keeps a smaller town from the National Address, but not a typed one", async () => {
    const c = await login();
    const town = { ...address, city: "الدرعية" };
    expect((await c.req("PUT", "/api/me/address", { ...town, shortCode: null })).status).toBe(400);
    const ok = await c.req("PUT", "/api/me/address", town);
    expect(ok.status).toBe(200);
    expect(ok.json.address.city).toBe("الدرعية");
  });
});
