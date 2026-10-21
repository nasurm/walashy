import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { emailProvider } from "../adapters/email/index.js";
import { otpProvider } from "../adapters/otp/index.js";
import { config, isDev } from "../config.js";
import { audit } from "../lib/audit.js";
import { base32Encode, decrypt, encrypt, hmac, lookupHash, randomDigits, safeEqual, verifyTotp } from "../lib/crypto.js";
import { SYSTEM, one, tx, type Db } from "../lib/db.js";
import { AppError, badRequest, forbidden } from "../lib/errors.js";
import { log } from "../lib/logger.js";
import { normalizePhone } from "../lib/phone.js";
import { rateLimit } from "../lib/ratelimit.js";
import { canonicalCity } from "../lib/cities.js";
import { maskContactInfo, maskEmail, maskPhone } from "../lib/redact.js";
import { normalizeDigits, type Locale } from "../lib/text.js";
import { SESSION_COOKIE, SESSION_DAYS, createSession, revokeSession } from "../lib/sessions.js";
import { actorOf, localeOf, noStore, parse, requireUser } from "../http.js";
import { randomBytes } from "node:crypto";

export const OTP_TTL_MIN = 10;
export const OTP_MAX_ATTEMPTS = 5;

/** Lower-cased and trimmed, so one address always maps to one account. */
export function normalizeEmail(input: string): string {
  const email = input.trim().toLowerCase();
  if (!z.email().safeParse(email).success) throw badRequest("Enter a valid e-mail address.");
  return email;
}
export const emailLookup = (email: string) => lookupHash(`email:${email}`);
export const emailCodeHash = (email: string, code: string) => hmac(config.LOOKUP_PEPPER, `email:${email}:${code}`);

/** The sign-in code e-mail, in the language the person is using. */
export function codeEmail(code: string, locale: Locale) {
  const ar = locale === "ar";
  const subject = ar ? `رمز الدخول إلى Walashy: ${code}` : `Your Walashy sign-in code: ${code}`;
  const [intro, expiry, ignore] = ar
    ? [
        "رمزك لتسجيل الدخول إلى Walashy هو:",
        `ينتهي خلال ${OTP_TTL_MIN} دقائق. لا تشارك هذا الرمز مع أي شخص، ففريق Walashy لن يطلبه منك أبداً.`,
        "إذا لم تطلب هذا الرمز فتجاهل هذه الرسالة.",
      ]
    : [
        "Your Walashy sign-in code is:",
        `It expires in ${OTP_TTL_MIN} minutes. Don't share it with anyone; Walashy staff will never ask for it.`,
        "If you didn't ask for this code, you can ignore this e-mail.",
      ];
  const text = `${intro}\n\n${code}\n\n${expiry}\n\n${ignore}\n`;
  // Same look as the app: white card, black wordmark, the code on a light grey tile. Inline styles only (e-mail clients).
  const html = `<!doctype html><html lang="${locale}" dir="${ar ? "rtl" : "ltr"}"><body style="margin:0;padding:32px 12px;background:#F5F5F7;font-family:-apple-system,'Segoe UI',Tahoma,Arial,sans-serif;color:#1D1D1F">
<div style="max-width:440px;margin:0 auto;background:#FFFFFF;border-radius:20px;padding:32px 28px">
<div dir="ltr" style="font-size:22px;font-weight:700;letter-spacing:-0.5px;margin:0 0 24px;text-align:${ar ? "right" : "left"}">Walashy</div>
<p style="margin:0 0 16px;font-size:16px;line-height:1.6">${intro}</p>
<p dir="ltr" style="margin:0 0 20px;padding:18px 0;background:#F5F5F7;border-radius:14px;font-size:32px;font-weight:700;letter-spacing:10px;text-align:center;color:#1D1D1F">${code}</p>
<p style="margin:0 0 12px;color:#6E6E73;font-size:14px;line-height:1.6">${expiry}</p>
<p style="margin:0;color:#6E6E73;font-size:13px;line-height:1.6">${ignore}</p>
</div></body></html>`;
  return { subject, text, html };
}

/** The configured admin phone number or e-mail becomes admin on its first sign-in (bootstrap). */
function isBootstrapAdmin(by: { phone?: string; email?: string }) {
  if (by.phone && config.ADMIN_PHONE) return normalizePhone(config.ADMIN_PHONE) === by.phone;
  if (by.email && config.ADMIN_EMAIL) return config.ADMIN_EMAIL.trim().toLowerCase() === by.email;
  return false;
}

async function auditBootstrap(db: Db, req: FastifyRequest, userId: string) {
  await audit(db, { actorId: userId, actorType: "system", action: "staff.bootstrap_admin", targetType: "user", targetId: userId, ip: req.ip, requestId: req.id });
}

/** True when this account was bootstrapped before, or staff have since set its role by hand. */
async function bootstrappedBefore(db: Db, userId: string) {
  return !!(await one(
    db,
    `SELECT 1 FROM audit_log WHERE target_type = 'user' AND target_id = $1
       AND (action = 'staff.bootstrap_admin' OR (action = 'admin.user.updated' AND details->'changes' ? 'staffRole')) LIMIT 1`,
    [userId],
  ));
}

const defaultName = (locale: Locale, suffix: string) => `${locale === "ar" ? "عضو" : "Member"} ${suffix}`;

async function auditRegistered(db: Db, req: FastifyRequest, userId: string) {
  await audit(db, { actorId: userId, actorType: "user", action: "user.registered", targetType: "user", targetId: userId, ip: req.ip, requestId: req.id });
}

async function startSession(req: FastifyRequest, reply: FastifyReply, userId: string) {
  const token = await createSession(userId, req.ip, req.headers["user-agent"]);
  reply.setCookie(SESSION_COOKIE, token, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure: !isDev || config.PUBLIC_URL.startsWith("https"),
    maxAge: SESSION_DAYS * 86_400,
  });
}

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
        u = await one(
          db,
          `INSERT INTO users (phone_hash, phone_enc, phone_last4, display_name, staff_role, locale)
           VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, status`,
          [ph, encrypt(e164), e164.slice(-4), defaultName(locale, e164.slice(-4)), isBootstrapAdmin({ phone: e164 }) ? "admin" : null, locale],
        );
        await auditRegistered(db, req, u.id);
        if (isBootstrapAdmin({ phone: e164 })) await auditBootstrap(db, req, u.id);
      }
      if (u.status !== "active") throw forbidden("This account is suspended. Contact support.");
      return u;
    });

    await startSession(req, reply, user.id);
    return { ok: true };
  });

  // --- E-mail code: the same flow registers a new account or signs in an existing one ---
  app.post("/api/auth/email/send", async (req, reply) => {
    noStore(reply);
    const email = normalizeEmail(parse(z.object({ email: z.string().max(254) }), req.body).email);
    const eh = emailLookup(email);
    await rateLimit(
      [
        { key: `otp:send:email:${eh}:10m`, max: 3, windowSec: 600 },
        { key: `otp:send:email:${eh}:1d`, max: 10, windowSec: 86_400 },
        { key: `otp:send:ip:${req.ip}:1h`, max: 20, windowSec: 3600 },
      ],
      "Too many codes requested. Wait a few minutes and try again.",
    );
    const code = randomDigits(6);
    try {
      await emailProvider.send({ to: email, ...codeEmail(code, localeOf(req)) });
    } catch (err) {
      log.error({ err: (err as Error).message, to: maskEmail(email) }, "sign-in e-mail failed");
      throw new AppError(503, "email_failed", "We couldn't send the e-mail right now. Try again in a minute.");
    }
    const challenge = await tx(SYSTEM, (db) =>
      one<{ id: string }>(
        db,
        `INSERT INTO otp_challenges (email_hash, code_hash, provider, expires_at)
         VALUES ($1, $2, $3, now() + make_interval(mins => $4)) RETURNING id`,
        [eh, emailCodeHash(email, code), `email:${emailProvider.name}`, OTP_TTL_MIN],
      ),
    );
    return {
      challengeId: challenge!.id,
      sentTo: maskEmail(email),
      expiresInSec: OTP_TTL_MIN * 60,
      // Development only, and only while e-mails are logged instead of sent.
      ...(isDev && emailProvider.name === "log" ? { devCode: code } : {}),
    };
  });

  app.post("/api/auth/email/verify", async (req, reply) => {
    noStore(reply);
    const body = parse(
      z.object({ challengeId: z.uuid(), email: z.string().max(254).transform(normalizeEmail), code: z.string().regex(/^\d{4,8}$/, "Enter the code from the e-mail.") }),
      req.body,
    );
    const eh = emailLookup(body.email);
    const locale = localeOf(req);
    await rateLimit(
      [
        { key: `otp:verify:email:${eh}:1h`, max: 10, windowSec: 3600 },
        { key: `otp:verify:ip:${req.ip}:1h`, max: 50, windowSec: 3600 },
      ],
      "Too many attempts. Request a new code later.",
    );

    // Count the attempt before checking, in its own transaction, so failures always stick.
    const ch = await tx(SYSTEM, (db) =>
      one(
        db,
        `UPDATE otp_challenges SET attempts = attempts + 1
         WHERE id = $1 AND email_hash = $2 AND consumed_at IS NULL AND expires_at > now() AND attempts < $3
         RETURNING id, code_hash`,
        [body.challengeId, eh, OTP_MAX_ATTEMPTS],
      ),
    );
    if (!ch) throw badRequest("This code has expired or was tried too many times. Request a new code.");
    if (!safeEqual(emailCodeHash(body.email, body.code), ch.code_hash)) throw badRequest("That code isn't right. Check the e-mail and try again.");

    const user = await tx(SYSTEM, async (db) => {
      const consumed = await db.query("UPDATE otp_challenges SET consumed_at = now() WHERE id = $1 AND consumed_at IS NULL", [ch.id]);
      if (!consumed.rowCount) throw badRequest("This code was already used. Request a new code.");
      const admin = isBootstrapAdmin({ email: body.email });
      let u = await one(db, "SELECT id, status, staff_role FROM users WHERE email_hash = $1", [eh]);
      if (!u) {
        const name = defaultName(locale, body.email.split("@")[0]!.slice(0, 24));
        u = await one(
          db,
          `INSERT INTO users (email_hash, email_enc, display_name, staff_role, locale)
           VALUES ($1, $2, $3, $4, $5) RETURNING id, status`,
          [eh, encrypt(body.email), name, admin ? "admin" : null, locale],
        );
        await auditRegistered(db, req, u.id);
        if (admin) await auditBootstrap(db, req, u.id);
      } else if (admin && !u.staff_role && !(await bootstrappedBefore(db, u.id))) {
        // ADMIN_EMAIL set after the account already existed: promote it once. An admin who later removed the role
        // (or a previous bootstrap) is respected; it isn't granted again on the next sign-in.
        await db.query("UPDATE users SET staff_role = 'admin', updated_at = now() WHERE id = $1", [u.id]);
        await auditBootstrap(db, req, u.id);
      }
      if (u.status !== "active") throw forbidden("This account is suspended. Contact support.");
      return u;
    });

    await startSession(req, reply, user.id);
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
        `SELECT u.phone_last4, u.email_enc, u.city, u.created_at,
           (SELECT count(*) FROM notifications n WHERE n.user_id = u.id AND n.read_at IS NULL) AS unread,
           -- Deals with messages this person hasn't read yet: the badge on the Deals tab.
           (SELECT count(*) FROM conversations c WHERE (c.buyer_id = u.id OR c.seller_id = u.id) AND EXISTS (
              SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND m.sender_id <> u.id
                AND m.created_at > coalesce((SELECT last_read_at FROM conversation_reads r WHERE r.conversation_id = c.id AND r.user_id = u.id), 'epoch'))) AS unread_deals
         FROM users u WHERE u.id = $1`,
        [u.id],
      ),
    );
    return {
      user: {
        id: u.id,
        displayName: u.displayName,
        city: extra.city,
        phone: extra.phone_last4 ? `•••• ${extra.phone_last4}` : null,
        email: extra.email_enc ? decrypt(extra.email_enc) : null, // only ever returned to the account owner
        staffRole: u.staffRole,
        mfaVerified: u.mfaVerified,
        totpEnabled: u.totpEnabled,
        sellerStatus: u.sellerStatus,
        locale: u.locale,
        unreadNotifications: extra.unread,
        unreadDeals: extra.unread_deals,
        memberSince: extra.created_at,
      },
    };
  });

  app.patch("/api/me", async (req) => {
    const u = requireUser(req);
    const body = parse(
      z.object({
        displayName: z.string().max(80).optional(),
        city: z.string().max(60).optional(),
        locale: z.enum(["en", "ar"]).optional(),
      }),
      req.body,
    );
    let displayName: string | null = null;
    if (body.displayName !== undefined) {
      displayName = body.displayName.trim().replace(/\s+/g, " ");
      if (displayName.length < 2 || displayName.length > 40) throw badRequest("Use a name of 2 to 40 characters.");
      // The name is public: keep phone numbers and e-mail addresses out of it.
      if (maskContactInfo(displayName).masked) throw badRequest("Leave contact details out of your name. Buyers and sellers talk in Walashy chat.");
    }
    let city: string | null = null;
    if (body.city !== undefined && body.city.trim()) {
      city = canonicalCity(body.city);
      if (!city) throw badRequest("Choose your city from the list.");
    }
    await tx(actorOf(req), (db) =>
      db.query(
        `UPDATE users SET display_name = coalesce($2, display_name), city = coalesce($3, city),
           locale = coalesce($4, locale), updated_at = now() WHERE id = $1`,
        [u.id, displayName, city, body.locale ?? null],
      ),
    );
    return { ok: true };
  });

  // Individuals just ask; shops add their commercial registration (10 digits) and VAT number (15 digits, 3…3),
  // which staff check against the Ministry of Commerce and ZATCA before verifying.
  app.post("/api/me/request-seller-verification", async (req) => {
    const u = requireUser(req);
    const body = parse(
      z.object({
        business: z
          .object({
            name: z.string().trim().min(2).max(120),
            crNumber: z.string().transform((v) => normalizeDigits(v).replace(/\s/g, "")).pipe(z.string().regex(/^[1-7]\d{9}$/, { error: "A commercial registration number is 10 digits." })),
            vatNumber: z
              .string()
              .transform((v) => normalizeDigits(v).replace(/\s/g, ""))
              .pipe(z.string().regex(/^3\d{13}3$/, { error: "A VAT number is 15 digits, starting and ending with 3." }))
              .nullable()
              .optional(),
          })
          .nullable()
          .optional(),
      }),
      req.body ?? {},
    );
    await tx(actorOf(req), async (db) => {
      if (body.business)
        await db.query(
          `INSERT INTO seller_businesses (user_id, business_name, cr_number, vat_number) VALUES ($1, $2, $3, $4)
           ON CONFLICT (user_id) DO UPDATE SET business_name = EXCLUDED.business_name, cr_number = EXCLUDED.cr_number, vat_number = EXCLUDED.vat_number, updated_at = now()`,
          [u.id, body.business.name, body.business.crNumber, body.business.vatNumber ?? null],
        );
      await db.query("UPDATE users SET seller_status = 'pending' WHERE id = $1 AND seller_status IN ('unverified', 'rejected')", [u.id]);
    });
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
      await db.query("UPDATE sessions SET mfa_verified = true, mfa_verified_at = now() WHERE id = $1", [u.sessionId]);
      await audit(db, { actorId: u.id, actorType: "staff", action: "staff.mfa_verified", targetType: "user", targetId: u.id, ip: req.ip, requestId: req.id });
    });
    return { ok: true };
  });
}
