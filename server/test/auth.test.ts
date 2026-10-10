import { describe, expect, it } from "vitest";
import { anon, login, ownerQuery, randPhone, staff } from "./helpers.js";

describe("OTP sign-in", () => {
  it("signs in with a valid code and creates a session", async () => {
    const c = await login();
    const me = await c.req("GET", "/api/me");
    expect(me.json.user.id).toBe(c.id);
    expect(me.json.user.phone).toMatch(/^•••• \d{4}$/); // never the full number
  });

  it("limits code requests per phone number", async () => {
    const call = anon();
    const phone = randPhone();
    for (let i = 0; i < 3; i++) expect((await call("POST", "/api/auth/otp/send", { phone })).status).toBe(200);
    const blocked = await call("POST", "/api/auth/otp/send", { phone });
    expect(blocked.status).toBe(429);
    expect(blocked.headers["retry-after"]).toBeDefined();
    // A different IP does not get around the per-phone limit.
    expect((await anon()("POST", "/api/auth/otp/send", { phone })).status).toBe(429);
  });

  it("limits code requests per IP address", async () => {
    const call = anon();
    let last = 0;
    for (let i = 0; i < 21; i++) last = (await call("POST", "/api/auth/otp/send", { phone: randPhone() })).status;
    expect(last).toBe(429);
  });

  it("burns a code after 5 wrong attempts, even if the 6th guess is right", async () => {
    const call = anon();
    const phone = randPhone();
    const sent = await call("POST", "/api/auth/otp/send", { phone });
    const wrong = sent.json.devCode === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i++) {
      const r = await call("POST", "/api/auth/otp/verify", { challengeId: sent.json.challengeId, phone, code: wrong });
      expect(r.status).toBe(400);
    }
    const right = await call("POST", "/api/auth/otp/verify", { challengeId: sent.json.challengeId, phone, code: sent.json.devCode });
    expect(right.status).toBe(400);
    expect(right.json.error.message).toMatch(/expired or was tried too many times/);
  });

  it("does not accept a code for a different phone number", async () => {
    const call = anon();
    const sent = await call("POST", "/api/auth/otp/send", { phone: randPhone() });
    const r = await call("POST", "/api/auth/otp/verify", { challengeId: sent.json.challengeId, phone: randPhone(), code: sent.json.devCode });
    expect(r.status).toBe(400);
  });

  it("accepts Arabic-Indic digits in the phone number and answers in Arabic", async () => {
    const call = anon();
    const r = await call("POST", "/api/auth/otp/send", { phone: "+١٥٥٥٠١٢٣٤٥٦" });
    expect(r.status).toBe(200);
    const bad = await call("POST", "/api/auth/otp/send", { phone: "12" }, { "x-locale": "ar" });
    expect(bad.status).toBe(400);
    const bad2 = await call("POST", "/api/auth/otp/send", { phone: "abcdefgh" }, { "x-locale": "ar" });
    expect(bad2.json.error.message).toBe("أدخل رقم جوال صحيحاً مع رمز الدولة.");
  });

  it("stores the phone number encrypted, never in plain text", async () => {
    const c = await login();
    const [row] = await ownerQuery("SELECT phone_hash, phone_enc, phone_last4 FROM users WHERE id = $1", [c.id]);
    expect(row.phone_enc).not.toContain(c.phone.slice(1));
    expect(row.phone_hash).not.toContain(c.phone.slice(1));
    expect(row.phone_last4).toBe(c.phone.slice(-4));
  });

  it("logs out and revokes the session", async () => {
    const c = await login();
    await c.req("POST", "/api/auth/logout", {});
    expect((await c.req("GET", "/api/me")).json.user).toBeNull();
  });

  it("blocks cross-site requests", async () => {
    const c = await login();
    const r = await c.req("PATCH", "/api/me", { displayName: "Hacked" }, { origin: "https://evil.example" });
    expect(r.status).toBe(403);
  });
});

describe("staff MFA", () => {
  it("requires TOTP before any admin access", async () => {
    const c = await login();
    await ownerQuery("UPDATE users SET staff_role = 'admin' WHERE id = $1", [c.id]);
    const again = await login(c.phone);
    expect((await again.req("GET", "/api/admin/overview")).status).toBe(403);
    const ok = await staff("admin");
    expect((await ok.req("GET", "/api/admin/overview")).status).toBe(200);
  });

  it("keeps payment operations to finance and admin roles", async () => {
    const mod = await staff("moderator");
    expect((await mod.req("GET", "/api/admin/payments")).status).toBe(403);
    expect((await mod.req("POST", "/api/admin/orders/00000000-0000-4000-8000-000000000000/refund", { amountCents: 100, reason: "test" })).status).toBe(403);
    const fin = await staff("finance");
    expect((await fin.req("GET", "/api/admin/payments")).status).toBe(200);
    expect((await fin.req("PUT", "/api/admin/settings/fees", { percent_bps: 600, fixed_cents: 0 })).status).toBe(403);
  });
});
