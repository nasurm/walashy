import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { emailProvider } from "../adapters/email/index.js";
import { otpProvider, type OtpSendResult } from "../adapters/otp/index.js";
import { isDev } from "../config.js";
import { audit } from "../lib/audit.js";
import { invalidateCatalog } from "../lib/cache.js";
import { decrypt, encrypt, lookupHash, randomDigits, safeEqual } from "../lib/crypto.js";
import { SYSTEM, one, tx, type Db } from "../lib/db.js";
import { AppError, badRequest } from "../lib/errors.js";
import { NOTIFY, notify } from "../lib/i18n.js";
import { log } from "../lib/logger.js";
import { normalizePhone } from "../lib/phone.js";
import { rateLimit } from "../lib/ratelimit.js";
import { maskEmail, maskPhone } from "../lib/redact.js";
import { REAUTH_MINUTES } from "../lib/sessions.js";
import { type Locale } from "../lib/text.js";
import { actorOf, localeOf, noStore, parse, requireReauth, requireUser } from "../http.js";
import { OTP_MAX_ATTEMPTS, OTP_TTL_MIN, codeEmail, emailCodeHash, emailLookup, normalizeEmail } from "./auth.js";

// The owner's private profile: how buyers may reach them directly (WhatsApp, calls), and adding a second way
// to sign in (an e-mail to a phone account, or a phone to an e-mail account), each proven with a code.
// Sign-in details, and the number buyers are sent to, change only after a fresh code to the account's own e-mail
// or phone (POST /api/me/reauth/*). The account is told about each sign-in change.

type SecurityChange = "email" | "phone";

const ALERT_COPY: Record<SecurityChange, { en: [string, string]; ar: [string, string] }> = {
  email: {
    en: ["Your Walashy sign-in e-mail was changed", "The e-mail address you sign in to Walashy with was just changed."],
    ar: ["تم تغيير البريد الإلكتروني لحسابك في Walashy", "تم للتو تغيير البريد الإلكتروني الذي تسجّل به الدخول إلى Walashy."],
  },
  phone: {
    en: ["Your Walashy mobile number was changed", "The mobile number you sign in to Walashy with was just changed."],
    ar: ["تم تغيير رقم الجوال لحسابك في Walashy", "تم للتو تغيير رقم الجوال الذي تسجّل به الدخول إلى Walashy."],
  },
};

function alertEmail(kind: SecurityChange, locale: Locale) {
  const ar = locale === "ar";
  const [subject, what] = ALERT_COPY[kind][ar ? "ar" : "en"];
  const tail = ar
    ? "إذا لم تقم بذلك فتواصل مع دعم Walashy فوراً من صفحة المساعدة."
    : "If this wasn't you, contact Walashy support right away from the Help page.";
  const text = `${what}\n\n${tail}\n`;
  const html = `<!doctype html><html lang="${locale}" dir="${ar ? "rtl" : "ltr"}"><body style="margin:0;padding:32px 12px;background:#F5F5F7;font-family:-apple-system,'Segoe UI',Tahoma,Arial,sans-serif;color:#1D1D1F">
<div style="max-width:440px;margin:0 auto;background:#FFFFFF;border-radius:20px;padding:32px 28px">
<div dir="ltr" style="font-size:22px;font-weight:700;letter-spacing:-0.5px;margin:0 0 24px;text-align:${ar ? "right" : "left"}">Walashy</div>
<p style="margin:0 0 16px;font-size:16px;line-height:1.6">${what}</p>
<p style="margin:0;color:#6E6E73;font-size:14px;line-height:1.6">${tail}</p>
</div></body></html>`;
  return { subject, text, html };
}

/** Sent instead of a code when someone tries to add an address that already belongs to an account. */
function alreadyLinkedEmail(locale: Locale) {
  const ar = locale === "ar";
  const subject = ar ? "محاولة لإضافة بريدك إلى حساب في Walashy" : "Someone tried to add your e-mail to a Walashy account";
  const body = ar
    ? "طلب شخص ما إضافة هذا البريد إلى حساب في Walashy، لكنه مرتبط بحسابك بالفعل، فلم نرسل أي رمز. لا حاجة لأي إجراء."
    : "Someone asked to add this e-mail to a Walashy account, but it already belongs to yours, so no code was sent. You don't need to do anything.";
  return { subject, text: `${body}\n`, html: `<p dir="${ar ? "rtl" : "ltr"}" style="font-family:-apple-system,'Segoe UI',Tahoma,Arial,sans-serif;font-size:15px;line-height:1.6">${body}</p>` };
}

/**
 * Tells the account about a change to how it signs in: an in-app notification, and an e-mail to the
 * address it had before the change (so a takeover can't silence it). Returns the e-mail send, to run after commit.
 */
async function securityAlert(db: Db, userId: string, kind: SecurityChange, previousEmail: string | null): Promise<() => void> {
  const tpl = { email: NOTIFY.securityEmailChanged, phone: NOTIFY.securityPhoneChanged }[kind];
  await notify(db, userId, `security.${kind}`, tpl, {}, "/account");
  const locale = ((await one(db, "SELECT locale FROM users WHERE id = $1", [userId]))?.locale ?? "ar") as Locale;
  return () => {
    if (!previousEmail) return;
    emailProvider
      .send({ to: previousEmail, ...alertEmail(kind, locale) })
      .catch((err) => log.warn({ err: (err as Error).message, to: maskEmail(previousEmail) }, "security alert e-mail failed"));
  };
}

const currentEmail = async (db: Db, userId: string) => {
  const r = await one(db, "SELECT email_enc FROM users WHERE id = $1", [userId]);
  return r?.email_enc ? (decrypt(r.email_enc) as string) : null;
};

export async function profileRoutes(app: FastifyInstance) {
  app.get("/api/me/profile", async (req, reply) => {
    noStore(reply);
    const u = requireUser(req);
    const row = await tx(actorOf(req), (db) =>
      one(db, "SELECT phone_last4, contact_whatsapp, contact_calls, contact_phone_last4 FROM users WHERE id = $1", [u.id]),
    );
    return { contact: contactView(row) };
  });

  // Direct contact. Chat always works; a seller can also let buyers reach them on WhatsApp or by phone.
  // The number used is the verified sign-in mobile, or a number typed here when the account has none.
  app.put("/api/me/contact-prefs", async (req) => {
    const u = requireUser(req);
    const body = parse(z.object({ whatsapp: z.boolean(), calls: z.boolean(), phone: z.string().min(6).max(24).nullish() }), req.body);
    // Changing the number buyers are sent to needs a fresh code, so a stolen session can't divert buyers.
    if (body.phone) requireReauth(req);
    await rateLimit([{ key: `contactprefs:${u.id}:1h`, max: 20, windowSec: 3600 }], "Too many attempts. Try again later.");
    const e164 = body.phone ? normalizePhone(body.phone) : null;
    const row = await tx(actorOf(req), async (db) => {
      const cur = await one(db, "SELECT phone_hash, contact_phone_enc FROM users WHERE id = $1", [u.id]);
      if ((body.whatsapp || body.calls) && !cur.phone_hash && !cur.contact_phone_enc && !e164)
        throw badRequest("Add the mobile number buyers should use.");
      const r = await one(
        db,
        `UPDATE users SET contact_whatsapp = $2, contact_calls = $3,
           contact_phone_enc = CASE WHEN $4::text IS NOT NULL THEN $4 ELSE contact_phone_enc END,
           contact_phone_last4 = CASE WHEN $5::text IS NOT NULL THEN $5 ELSE contact_phone_last4 END, updated_at = now()
         WHERE id = $1 RETURNING phone_last4, contact_whatsapp, contact_calls, contact_phone_last4`,
        [u.id, body.whatsapp, body.calls, e164 ? encrypt(e164) : null, e164 ? e164.slice(-4) : null],
      );
      await audit(db, {
        actorId: u.id,
        actorType: "user",
        action: "user.contact_prefs",
        targetType: "user",
        targetId: u.id,
        details: { whatsapp: body.whatsapp, calls: body.calls, numberChanged: !!e164 },
        ip: req.ip,
        requestId: req.id,
      });
      return r;
    });
    invalidateCatalog();
    return { ok: true, contact: contactView(row) };
  });

  // --- Confirm it's you: a code to the account's own e-mail (or phone) unlocks sensitive changes for a few minutes ---
  app.post("/api/me/reauth/send", async (req, reply) => {
    noStore(reply);
    const u = requireUser(req);
    await rateLimit(
      [
        { key: `reauth:send:${u.id}:10m`, max: 3, windowSec: 600 },
        { key: `reauth:send:${u.id}:1d`, max: 10, windowSec: 86_400 },
      ],
      "Too many codes requested. Wait a few minutes and try again.",
    );
    const row = await tx(SYSTEM, (db) => one(db, "SELECT email_enc, email_hash, phone_enc, phone_hash FROM users WHERE id = $1", [u.id]));
    if (row?.email_enc) {
      const email = decrypt(row.email_enc);
      const code = randomDigits(6);
      try {
        await emailProvider.send({ to: email, ...codeEmail(code, localeOf(req)) });
      } catch (err) {
        log.error({ err: (err as Error).message, to: maskEmail(email) }, "re-check e-mail failed");
        throw new AppError(503, "email_failed", "We couldn't send the e-mail right now. Try again in a minute.");
      }
      const ch = await tx(SYSTEM, (db) =>
        one<{ id: string }>(
          db,
          `INSERT INTO otp_challenges (email_hash, code_hash, provider, expires_at, user_id, purpose)
           VALUES ($1, $2, $3, now() + make_interval(mins => $4), $5, 'reauth') RETURNING id`,
          [row.email_hash, emailCodeHash(email, code), `email:${emailProvider.name}`, OTP_TTL_MIN, u.id],
        ),
      );
      return { challengeId: ch!.id, channel: "email", sentTo: maskEmail(email), ...(isDev && emailProvider.name === "log" ? { devCode: code } : {}) };
    }
    if (!row?.phone_enc) throw badRequest("Add an e-mail address to your account first.");
    const e164 = decrypt(row.phone_enc);
    const sent = await otpProvider.send(e164);
    const ch = await tx(SYSTEM, (db) =>
      one<{ id: string }>(
        db,
        `INSERT INTO otp_challenges (phone_hash, code_hash, provider, expires_at, user_id, purpose)
         VALUES ($1, $2, $3, now() + make_interval(mins => $4), $5, 'reauth') RETURNING id`,
        [row.phone_hash, sent.codeHash, otpProvider.name, OTP_TTL_MIN, u.id],
      ),
    );
    return { challengeId: ch!.id, channel: "phone", sentTo: maskPhone(e164), ...(isDev && sent.devCode ? { devCode: sent.devCode } : {}) };
  });

  app.post("/api/me/reauth/verify", async (req, reply) => {
    noStore(reply);
    const u = requireUser(req);
    const body = parse(z.object({ challengeId: z.uuid(), code: z.string().regex(/^\d{6}$/, "Enter the 6-digit code.") }), req.body);
    await rateLimit([{ key: `reauth:verify:${u.id}:1h`, max: 10, windowSec: 3600 }], "Too many attempts. Request a new code later.");
    const ch = await tx(SYSTEM, (db) =>
      one(
        db,
        `UPDATE otp_challenges SET attempts = attempts + 1
         WHERE id = $1 AND user_id = $2 AND purpose = 'reauth' AND consumed_at IS NULL AND expires_at > now() AND attempts < $3
         RETURNING id, code_hash, email_hash`,
        [body.challengeId, u.id, OTP_MAX_ATTEMPTS],
      ),
    );
    if (!ch) throw badRequest("This code has expired or was tried too many times. Request a new code.");
    const row = await tx(SYSTEM, (db) => one(db, "SELECT email_enc, phone_enc FROM users WHERE id = $1", [u.id]));
    const ok = ch.email_hash
      ? !!row?.email_enc && safeEqual(emailCodeHash(decrypt(row.email_enc), body.code), ch.code_hash ?? "")
      : !!row?.phone_enc && (await otpProvider.verify(decrypt(row.phone_enc), body.code, ch.code_hash));
    if (!ok) throw badRequest("That code isn't right. Check it and try again.");
    await tx(SYSTEM, async (db) => {
      const consumed = await db.query("UPDATE otp_challenges SET consumed_at = now() WHERE id = $1 AND consumed_at IS NULL", [ch.id]);
      if (!consumed.rowCount) throw badRequest("This code was already used. Request a new code.");
      await db.query("UPDATE sessions SET reauth_at = now() WHERE id = $1", [u.sessionId]);
      await audit(db, { actorId: u.id, actorType: "user", action: "user.reauthenticated", targetType: "user", targetId: u.id, ip: req.ip, requestId: req.id });
    });
    return { ok: true, validMinutes: REAUTH_MINUTES };
  });

  // --- Add an e-mail address to the account ---
  app.post("/api/me/contact/email/send", async (req, reply) => {
    noStore(reply);
    const u = requireReauth(req);
    const email = normalizeEmail(parse(z.object({ email: z.string().max(254) }), req.body).email);
    const eh = emailLookup(email);
    await rateLimit(
      [
        { key: `otp:send:email:${eh}:10m`, max: 3, windowSec: 600 },
        { key: `contact:send:user:${u.id}:1h`, max: 10, windowSec: 3600 },
      ],
      "Too many codes requested. Wait a few minutes and try again.",
    );
    const taken = await tx(SYSTEM, (db) => one(db, "SELECT id FROM users WHERE email_hash = $1", [eh]));
    if (taken?.id === u.id) throw badRequest("This e-mail is already on your account.");
    // An address that belongs to another account gets a heads-up instead of a code, and the reply looks the same
    // either way, so this can't be used to find out who has an account.
    const code = randomDigits(6);
    try {
      await emailProvider.send({ to: email, ...(taken ? alreadyLinkedEmail(localeOf(req)) : codeEmail(code, localeOf(req))) });
    } catch (err) {
      log.error({ err: (err as Error).message, to: maskEmail(email) }, "contact e-mail failed");
      throw new AppError(503, "email_failed", "We couldn't send the e-mail right now. Try again in a minute.");
    }
    const ch = await tx(SYSTEM, (db) =>
      one<{ id: string }>(
        db,
        `INSERT INTO otp_challenges (email_hash, code_hash, provider, expires_at, user_id)
         VALUES ($1, $2, $3, now() + make_interval(mins => $4), $5) RETURNING id`,
        [eh, taken ? null : emailCodeHash(email, code), `email:${emailProvider.name}`, OTP_TTL_MIN, u.id],
      ),
    );
    return { challengeId: ch!.id, sentTo: email, ...(isDev && emailProvider.name === "log" && !taken ? { devCode: code } : {}) };
  });

  app.post("/api/me/contact/email/verify", async (req) => {
    const u = requireReauth(req);
    const body = parse(z.object({ challengeId: z.uuid(), email: z.string().max(254), code: z.string().regex(/^\d{6}$/, "Enter the 6-digit code.") }), req.body);
    const email = normalizeEmail(body.email);
    const eh = emailLookup(email);
    await rateLimit([{ key: `otp:verify:email:${eh}:1h`, max: 10, windowSec: 3600 }], "Too many attempts. Request a new code later.");
    const ch = await tx(SYSTEM, (db) =>
      one(
        db,
        `UPDATE otp_challenges SET attempts = attempts + 1
         WHERE id = $1 AND email_hash = $2 AND user_id = $4 AND consumed_at IS NULL AND expires_at > now() AND attempts < $3
         RETURNING id, code_hash`,
        [body.challengeId, eh, OTP_MAX_ATTEMPTS, u.id],
      ),
    );
    if (!ch) throw badRequest("This code has expired or was tried too many times. Request a new code.");
    if (!ch.code_hash || !safeEqual(emailCodeHash(email, body.code), ch.code_hash)) throw badRequest("That code isn't right. Check the e-mail and try again.");
    const sendAlert = await tx(SYSTEM, async (db) => {
      await db.query("UPDATE otp_challenges SET consumed_at = now() WHERE id = $1", [ch.id]);
      const taken = await one(db, "SELECT id FROM users WHERE email_hash = $1 AND id <> $2", [eh, u.id]);
      if (taken) throw badRequest("That code isn't right. Check the e-mail and try again.");
      const previous = await currentEmail(db, u.id);
      await db.query("UPDATE users SET email_hash = $2, email_enc = $3, updated_at = now() WHERE id = $1", [u.id, eh, encrypt(email)]);
      await audit(db, { actorId: u.id, actorType: "user", action: previous ? "user.email_changed" : "user.email_added", targetType: "user", targetId: u.id, ip: req.ip, requestId: req.id });
      return previous ? securityAlert(db, u.id, "email", previous) : () => {};
    });
    sendAlert();
    return { ok: true };
  });

  // --- Add a mobile number to the account ---
  app.post("/api/me/contact/phone/send", async (req, reply) => {
    noStore(reply);
    const u = requireReauth(req);
    const e164 = normalizePhone(parse(z.object({ phone: z.string().min(6).max(24) }), req.body).phone);
    const ph = lookupHash(e164);
    await rateLimit(
      [
        { key: `otp:send:phone:${ph}:10m`, max: 3, windowSec: 600 },
        { key: `contact:send:user:${u.id}:1h`, max: 10, windowSec: 3600 },
      ],
      "Too many codes requested. Wait a few minutes and try again.",
    );
    const taken = await tx(SYSTEM, (db) => one(db, "SELECT id FROM users WHERE phone_hash = $1", [ph]));
    if (taken?.id === u.id) throw badRequest("This number is already on your account.");
    // A number on another account gets no code, but the reply looks the same (no account lookups through here).
    const sent: OtpSendResult = taken ? { codeHash: null } : await otpProvider.send(e164);
    const ch = await tx(SYSTEM, (db) =>
      one<{ id: string }>(
        db,
        `INSERT INTO otp_challenges (phone_hash, code_hash, provider, expires_at, user_id)
         VALUES ($1, $2, $3, now() + make_interval(mins => $4), $5) RETURNING id`,
        [ph, sent.codeHash, taken ? "none" : otpProvider.name, OTP_TTL_MIN, u.id],
      ),
    );
    return { challengeId: ch!.id, sentTo: maskPhone(e164), ...(isDev && sent.devCode ? { devCode: sent.devCode } : {}) };
  });

  app.post("/api/me/contact/phone/verify", async (req) => {
    const u = requireReauth(req);
    const body = parse(z.object({ challengeId: z.uuid(), phone: z.string().min(6).max(24), code: z.string().regex(/^\d{6}$/, "Enter the 6-digit code.") }), req.body);
    const e164 = normalizePhone(body.phone);
    const ph = lookupHash(e164);
    await rateLimit([{ key: `otp:verify:phone:${ph}:1h`, max: 10, windowSec: 3600 }], "Too many attempts. Request a new code later.");
    const ch = await tx(SYSTEM, (db) =>
      one(
        db,
        `UPDATE otp_challenges SET attempts = attempts + 1
         WHERE id = $1 AND phone_hash = $2 AND user_id = $4 AND consumed_at IS NULL AND expires_at > now() AND attempts < $3
         RETURNING id, code_hash, provider`,
        [body.challengeId, ph, OTP_MAX_ATTEMPTS, u.id],
      ),
    );
    if (!ch) throw badRequest("This code has expired or was tried too many times. Request a new code.");
    if (ch.provider === "none" || !(await otpProvider.verify(e164, body.code, ch.code_hash)))
      throw badRequest("That code isn't right. Check the text message and try again.");
    const sendAlert = await tx(SYSTEM, async (db) => {
      await db.query("UPDATE otp_challenges SET consumed_at = now() WHERE id = $1", [ch.id]);
      const taken = await one(db, "SELECT id FROM users WHERE phone_hash = $1 AND id <> $2", [ph, u.id]);
      if (taken) throw badRequest("That code isn't right. Check the text message and try again.");
      const had = await one(db, "SELECT phone_hash FROM users WHERE id = $1", [u.id]);
      await db.query("UPDATE users SET phone_hash = $2, phone_enc = $3, phone_last4 = $4, updated_at = now() WHERE id = $1", [u.id, ph, encrypt(e164), e164.slice(-4)]);
      await audit(db, { actorId: u.id, actorType: "user", action: had?.phone_hash ? "user.phone_changed" : "user.phone_added", targetType: "user", targetId: u.id, ip: req.ip, requestId: req.id });
      return had?.phone_hash ? securityAlert(db, u.id, "phone", await currentEmail(db, u.id)) : () => {};
    });
    sendAlert();
    return { ok: true };
  });
}

type ContactRow = { phone_last4: string | null; contact_whatsapp: boolean; contact_calls: boolean; contact_phone_last4: string | null };

/** What the owner sees of their direct-contact setup: which number buyers get, and whether it's verified. */
function contactView(r: ContactRow) {
  const last4 = r.phone_last4 ?? r.contact_phone_last4;
  return {
    whatsapp: r.contact_whatsapp,
    calls: r.contact_calls,
    number: last4 ? `•••• ${last4}` : null,
    numberVerified: !!r.phone_last4,
  };
}
