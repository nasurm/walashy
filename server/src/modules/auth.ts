import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { otpProvider } from "../adapters/otp/index.js";
import { config, isDev } from "../config.js";
import { audit } from "../lib/audit.js";
import { base32Encode, decrypt, encrypt, lookupHash, verifyTotp } from "../lib/crypto.js";
import { SYSTEM, one, tx } from "../lib/db.js";
import { badRequest, forbidden } from "../lib/errors.js";
import { normalizePhone } from "../lib/phone.js";
import { rateLimit } from "../lib/ratelimit.js";
import { maskPhone } from "../lib/redact.js";
import { SESSION_COOKIE, SESSION_DAYS, createSession, revokeSession } from "../lib/sessions.js";
import { actorOf, localeOf, noStore, parse, requireUser } from "../http.js";
import { randomBytes } from "node:crypto";

const OTP_TTL_MIN = 10;
const OTP_MAX_ATTEMPTS = 5;

export async function authRoutes(app: FastifyInstance) {
  app.post("/api/auth/otp/send", async (req, reply) => {
    noStore(reply);
    const { phone } = parse(z.object({ phone: z.string().min(6).max(24) }), req.body);
    const e164 = normalizePhone(phone);
    const ph = lookupHash(e164);
    await rateLimit(
      [
        { key: `otp:send:phone:${ph}:10m`, max: 3, windowSec: 600 },
        { key: `otp:send:phone:${ph}:1d`, max: 10, windowSec: 86_400 },
        { key: `otp:send:ip:${req.ip}:1h`, max: 20, windowSec: 3600 },
      ],
      "Too many codes requested. Wait a few minutes and try again.",
    );
    const sent = await otpProvider.send(e164);
    const challenge = await tx(SYSTEM, (db) =>
      one<{ id: string }>(
        db,
        `INSERT INTO otp_challenges (phone_hash, code_hash, provider, expires_at)
         VALUES ($1, $2, $3, now() + make_interval(mins => $4)) RETURNING id`,
        [ph, sent.codeHash, otpProvider.name, OTP_TTL_MIN],
      ),
    );
    return {
      challengeId: challenge!.id,
      sentTo: maskPhone(e164),
      expiresInSec: OTP_TTL_MIN * 60,
      // Development only: shown on screen so the flow can be tested without SMS.
      ...(isDev && sent.devCode ? { devCode: sent.devCode } : {}),
    };
  });

  app.post("/api/auth/otp/verify", async (req, reply) => {
    noStore(reply);
    const body = parse(
      z.object({ challengeId: z.uuid(), phone: z.string().min(6).max(24), code: z.string().regex(/^\d{4,8}$/, "Enter the code from the text message.") }),
      req.body,
    );
    const e164 = normalizePhone(body.phone);
    const ph = lookupHash(e164);
    const locale = localeOf(req);
    await rateLimit(
      [
        { key: `otp:verify:phone:${ph}:1h`, max: 10, windowSec: 3600 },
        { key: `otp:verify:ip:${req.ip}:1h`, max: 50, windowSec: 3600 },
      ],
      "Too many attempts. Request a new code later.",
    );

    // Count the attempt before checking, in its own transaction, so failures always stick.
    const ch = await tx(SYSTEM, (db) =>
      one(
        db,
        `UPDATE otp_challenges SET attempts = attempts + 1
         WHERE id = $1 AND phone_hash = $2 AND consumed_at IS NULL AND expires_at > now() AND attempts < $3
         RETURNING id, code_hash`,
        [body.challengeId, ph, OTP_MAX_ATTEMPTS],
      ),
    );
    if (!ch) throw badRequest("This code has expired or was tried too many times. Request a new code.");
    const ok = await otpProvider.verify(e164, body.code, ch.code_hash);
    if (!ok) throw badRequest("That code isn't right. Check the text message and try again.");

    const user = await tx(SYSTEM, async (db) => {
      const consumed = await db.query("UPDATE otp_challenges SET consumed_at = now() WHERE id = $1 AND consumed_at IS NULL", [ch.id]);
      if (!consumed.rowCount) throw badRequest("This code was already used. Request a new code.");
      let u = await one(db, "SELECT id, status FROM users WHERE phone_hash = $1", [ph]);
      if (!u) {
        const isBootstrapAdmin = !!config.ADMIN_PHONE && normalizePhone(config.ADMIN_PHONE) === e164;
        u = await one(
          db,
          `INSERT INTO users (phone_hash, phone_enc, phone_last4, display_name, staff_role, locale)
           VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, status`,
          [ph, encrypt(e164), e164.slice(-4), `${locale === "ar" ? "عضو" : "Member"} ${e164.slice(-4)}`, isBootstrapAdmin ? "admin" : null, locale],
        );
        await audit(db, { actorId: u.id, actorType: "user", action: "user.registered", targetType: "user", targetId: u.id, ip: req.ip, requestId: req.id });
      }
      if (u.status !== "active") throw forbidden("This account is suspended. Contact support.");
      return u;
    });

    const token = await createSession(user.id, req.ip, req.headers["user-agent"]);
    reply.setCookie(SESSION_COOKIE, token, {
      path: "/",
      httpOnly: true,
      sameSite: "lax",
      secure: !isDev || config.PUBLIC_URL.startsWith("https"),
      maxAge: SESSION_DAYS * 86_400,
    });
    return { ok: true };
  });

  app.post("/api/auth/logout", async (req, reply) => {
    if (req.user) await revokeSession(req.user.sessionId);
    reply.clearCookie(SESSION_COOKIE, { path: "/" });
    return { ok: true };
  });

  app.get("/api/me", async (req, reply) => {
    noStore(reply);
    if (!req.user) return { user: null };
    const u = req.user;
    const extra = await tx(actorOf(req), (db) =>
      one(
        db,
        `SELECT u.phone_last4, u.city, u.created_at,
           (SELECT count(*) FROM notifications n WHERE n.user_id = u.id AND n.read_at IS NULL) AS unread
         FROM users u WHERE u.id = $1`,
        [u.id],
      ),
    );
    return {
      user: {
        id: u.id,
        displayName: u.displayName,
        city: extra.city,
        phone: `•••• ${extra.phone_last4}`,
        staffRole: u.staffRole,
        mfaVerified: u.mfaVerified,
        totpEnabled: u.totpEnabled,
        sellerStatus: u.sellerStatus,
        locale: u.locale,
        unreadNotifications: extra.unread,
        memberSince: extra.created_at,
      },
    };
  });

  app.patch("/api/me", async (req) => {
    const u = requireUser(req);
    const body = parse(
      z.object({
        displayName: z.string().trim().min(2).max(40).optional(),
        city: z.string().trim().max(60).optional(),
        locale: z.enum(["en", "ar"]).optional(),
      }),
      req.body,
    );
    await tx(actorOf(req), (db) =>
      db.query(
        `UPDATE users SET display_name = coalesce($2, display_name), city = coalesce($3, city),
           locale = coalesce($4, locale), updated_at = now() WHERE id = $1`,
        [u.id, body.displayName ?? null, body.city ?? null, body.locale ?? null],
      ),
    );
    return { ok: true };
  });

  app.post("/api/me/request-seller-verification", async (req) => {
    const u = requireUser(req);
    await tx(actorOf(req), (db) =>
      db.query("UPDATE users SET seller_status = 'pending' WHERE id = $1 AND seller_status IN ('unverified', 'rejected')", [u.id]),
    );
    return { ok: true };
  });

  // --- Staff MFA (TOTP) ---
  app.post("/api/auth/mfa/setup", async (req, reply) => {
    noStore(reply);
    const u = requireUser(req);
    if (!u.staffRole) throw forbidden();
    if (u.totpEnabled) throw badRequest("Your authenticator is already set up.");
    const secret = base32Encode(randomBytes(20));
    await tx(SYSTEM, (db) => db.query("UPDATE users SET totp_secret_enc = $2 WHERE id = $1", [u.id, encrypt(secret)]));
    const label = encodeURIComponent(`Walashy:${u.displayName}`);
    return { secret, otpauthUrl: `otpauth://totp/${label}?secret=${secret}&issuer=Walashy` };
  });

  app.post("/api/auth/mfa/verify", async (req) => {
    const u = requireUser(req);
    if (!u.staffRole) throw forbidden();
    const { code } = parse(z.object({ code: z.string().regex(/^\d{6}$/, "Enter the 6-digit code.") }), req.body);
    await rateLimit([{ key: `mfa:${u.id}:15m`, max: 8, windowSec: 900 }], "Too many attempts. Wait 15 minutes.");
    await tx(SYSTEM, async (db) => {
      const row = await one(db, "SELECT totp_secret_enc FROM users WHERE id = $1", [u.id]);
      if (!row?.totp_secret_enc) throw badRequest("Set up your authenticator first.");
      if (!verifyTotp(decrypt(row.totp_secret_enc), code)) throw badRequest("That code isn't right.");
      await db.query("UPDATE users SET totp_enabled = true WHERE id = $1", [u.id]);
      await db.query("UPDATE sessions SET mfa_verified = true WHERE id = $1", [u.sessionId]);
      await audit(db, { actorId: u.id, actorType: "staff", action: "staff.mfa_verified", targetType: "user", targetId: u.id, ip: req.ip, requestId: req.id });
    });
    return { ok: true };
  });
}
