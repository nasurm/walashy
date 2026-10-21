import { randomInt } from "node:crypto";
import { describe, expect, it } from "vitest";
import { anon, login, ownerQuery, reauth } from "./helpers.js";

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

  it("lets a seller take WhatsApp and calls on their verified number, or a typed one", async () => {
    const c = await login();
    expect((await anon()("GET", "/api/me/profile")).status).toBe(401);
    expect((await c.req("GET", "/api/me/profile")).json.contact).toEqual({ whatsapp: false, calls: false, number: `•••• ${c.phone.slice(-4)}`, numberVerified: true });
    const on = await c.req("PUT", "/api/me/contact-prefs", { whatsapp: true, calls: false });
    expect(on.json.contact).toMatchObject({ whatsapp: true, calls: false, numberVerified: true });

    // An e-mail-only account must give a number first; it's then shown as unverified.
    const call = anon();
    const email = `w${randomInt(0, 1e9)}@example.com`;
    const s = await call("POST", "/api/auth/email/send", { email });
    const v = await call("POST", "/api/auth/email/verify", { challengeId: s.json.challengeId, email, code: s.json.devCode });
    const cookie = String(v.headers["set-cookie"]).split(";")[0]!;
    const req = ((m: string, p: string, b?: unknown) => call(m, p, b, { cookie })) as Parameters<typeof reauth>[0];
    expect((await req("PUT", "/api/me/contact-prefs", { whatsapp: true, calls: true })).status).toBe(400);
    // Setting the number buyers are sent to needs a fresh code first, so a stolen session can't divert buyers.
    expect((await req("PUT", "/api/me/contact-prefs", { whatsapp: true, calls: true, phone: "0551234567" })).json.error.code).toBe("reauth_required");
    await reauth(req);
    const typed = await req("PUT", "/api/me/contact-prefs", { whatsapp: true, calls: true, phone: "0551234567" });
    expect(typed.json.contact).toEqual({ whatsapp: true, calls: true, number: "•••• 4567", numberVerified: false });
    const [row] = await ownerQuery("SELECT contact_phone_enc FROM users WHERE email_hash IS NOT NULL AND contact_phone_last4 = '4567' ORDER BY created_at DESC LIMIT 1");
    expect(row.contact_phone_enc).not.toContain("551234567");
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
