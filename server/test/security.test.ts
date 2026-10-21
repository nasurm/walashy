import { randomInt } from "node:crypto";
import { describe, expect, it } from "vitest";
import { config } from "../src/config.js";
import { decrypt, encrypt } from "../src/lib/crypto.js";
import { ORIGIN, anon, getApp, login, ownerQuery, reauth, staff } from "./helpers.js";

// Fixes from the October 2026 security review.

const VALID_IBAN = "SA03 8000 0000 6080 1016 7519";
const randEmail = () => `s${randomInt(0, 1e9)}@example.com`;

async function emailSession(email: string) {
  const call = anon();
  const s = await call("POST", "/api/auth/email/send", { email });
  const v = await call("POST", "/api/auth/email/verify", { challengeId: s.json.challengeId, email, code: s.json.devCode });
  const cookie = String(v.headers["set-cookie"]).split(";")[0]!;
  const me = (await call("GET", "/api/me", undefined, { cookie })).json.user;
  return { me, req: (method: string, url: string, body?: unknown) => call(method, url, body, { cookie }) };
}

describe("sensitive account changes", () => {
  it("needs a fresh code before the payout account changes, tells the owner, and starts a payout hold", async () => {
    const c = await login();
    const body = { holderName: "Sara Alqahtani", iban: VALID_IBAN, confirm: true };
    const blocked = await c.req("PUT", "/api/me/payout", body);
    expect(blocked.status).toBe(403);
    expect(blocked.json.error.code).toBe("reauth_required");

    await reauth(c.req);
    const ok = await c.req("PUT", "/api/me/payout", body);
    expect(ok.status).toBe(200);
    expect(ok.json.holdHours).toBe(72);
    const [u] = await ownerQuery("SELECT payout_changed_at FROM users WHERE id = $1", [c.id]);
    expect(u.payout_changed_at).not.toBeNull();
    const notes = (await c.req("GET", "/api/notifications")).json.notifications;
    expect(notes.some((n: { type: string }) => n.type === "security.payout")).toBe(true);

    // The re-check belongs to that session, and only lasts a few minutes.
    const other = await login(c.phone);
    expect((await other.req("PUT", "/api/me/payout", body)).status).toBe(403);
    await ownerQuery("UPDATE sessions SET reauth_at = now() - interval '1 hour' WHERE user_id = $1", [c.id]);
    expect((await c.req("PUT", "/api/me/payout", body)).status).toBe(403);
  });

  it("accepts a re-check code only from the account it was sent for", async () => {
    const [a, b] = await Promise.all([login(), login()]);
    const sent = await a.req("POST", "/api/me/reauth/send", {});
    expect(sent.json.channel).toBe("phone");
    expect((await b.req("POST", "/api/me/reauth/verify", { challengeId: sent.json.challengeId, code: sent.json.devCode })).status).toBe(400);
    expect((await a.req("POST", "/api/me/reauth/verify", { challengeId: sent.json.challengeId, code: sent.json.devCode })).status).toBe(200);
    // One use only.
    expect((await a.req("POST", "/api/me/reauth/verify", { challengeId: sent.json.challengeId, code: sent.json.devCode })).status).toBe(400);
  });

  it("won't accept a sign-in code in place of an add-e-mail code", async () => {
    const c = await login();
    await reauth(c.req);
    const email = randEmail();
    // A sign-in challenge for the same address, requested by anyone, isn't bound to this account.
    const signin = await anon()("POST", "/api/auth/email/send", { email });
    const r = await c.req("POST", "/api/me/contact/email/verify", { challengeId: signin.json.challengeId, email, code: signin.json.devCode });
    expect(r.status).toBe(400);
  });

  it("replacing the sign-in e-mail needs a re-check, and is recorded and announced", async () => {
    const first = randEmail();
    const s = await emailSession(first);
    const next = randEmail();
    expect((await s.req("POST", "/api/me/contact/email/send", { email: next })).status).toBe(403);
    await reauth(s.req);
    const sent = await s.req("POST", "/api/me/contact/email/send", { email: next });
    expect((await s.req("POST", "/api/me/contact/email/verify", { challengeId: sent.json.challengeId, email: next, code: sent.json.devCode })).status).toBe(200);
    expect((await s.req("GET", "/api/me")).json.user.email).toBe(next);
    const [row] = await ownerQuery("SELECT 1 FROM audit_log WHERE target_id = $1 AND action = 'user.email_changed'", [s.me.id]);
    expect(row).toBeTruthy();
    const notes = (await s.req("GET", "/api/notifications")).json.notifications;
    expect(notes.some((n: { type: string }) => n.type === "security.email")).toBe(true);
  });
});

describe("staff sessions", () => {
  it("expire after two idle hours, and MFA must be redone after twelve", async () => {
    const s = await staff("admin");
    expect((await s.req("GET", "/api/admin/overview")).status).toBe(200);

    await ownerQuery("UPDATE sessions SET mfa_verified_at = now() - interval '13 hours' WHERE user_id = $1 AND mfa_verified", [s.id]);
    expect((await s.req("GET", "/api/admin/overview")).status).toBe(403);
    expect((await s.req("GET", "/api/me")).json.user.mfaVerified).toBe(false);

    await ownerQuery("UPDATE sessions SET last_seen_at = now() - interval '3 hours' WHERE user_id = $1", [s.id]);
    expect((await s.req("GET", "/api/me")).json.user).toBeNull();

    // Customers keep their long sessions.
    const c = await login();
    await ownerQuery("UPDATE sessions SET last_seen_at = now() - interval '3 hours' WHERE user_id = $1", [c.id]);
    expect((await c.req("GET", "/api/me")).json.user.id).toBe(c.id);
  });

  it("promotes the ADMIN_EMAIL account once, so removing the role sticks", async () => {
    const email = randEmail();
    const before = config.ADMIN_EMAIL;
    try {
      expect((await emailSession(email)).me.staffRole).toBeNull();
      config.ADMIN_EMAIL = email; // set after the account already existed
      const promoted = await emailSession(email);
      expect(promoted.me.staffRole).toBe("admin");

      const admin = await staff("admin");
      expect((await admin.req("PATCH", `/api/admin/users/${promoted.me.id}`, { staffRole: null, reason: "Left the team" })).status).toBe(200);
      expect((await emailSession(email)).me.staffRole).toBeNull();
    } finally {
      config.ADMIN_EMAIL = before;
    }
  });
});

describe("request handling", () => {
  it("refuses a malformed Referer instead of failing with a server error", async () => {
    const a = await getApp();
    const r = await a.inject({ method: "POST", url: "/api/auth/email/send", headers: { referer: "::not a url::", "content-type": "application/json" }, payload: "{}" });
    expect(r.statusCode).toBe(403);
  });

  it("sends a content security policy without inline styles or scripts", async () => {
    const a = await getApp();
    const csp = String((await a.inject({ method: "GET", url: "/healthz", headers: { origin: ORIGIN } })).headers["content-security-policy"]);
    expect(csp).toContain("style-src 'self';");
    expect(csp).not.toContain("unsafe-inline");
  });

  it("checks the listing belongs to you before reading an upload", async () => {
    const [seller, other] = await Promise.all([login(), login()]);
    const { id } = (await seller.req("POST", "/api/listings", { category: "phone", mode: "manual" })).json;
    // Not an image at all: an owner gets "not a supported image", anyone else a plain 404 before any decoding.
    expect((await seller.upload(`/api/listings/${id}/photos?view=front`, Buffer.from("not an image at all"))).status).toBe(400);
    expect((await other.upload(`/api/listings/${id}/photos?view=front`, Buffer.from("not an image at all"))).status).toBe(404);
  });

  it("rejects ciphertexts with a shortened authentication tag", () => {
    const [v, iv, tag, ct] = encrypt("+966500000000").split(".");
    expect(decrypt([v, iv, tag, ct].join("."))).toBe("+966500000000");
    const short = Buffer.from(tag!, "base64url").subarray(0, 4).toString("base64url");
    expect(() => decrypt([v, iv, short, ct].join("."))).toThrow();
  });
});
