import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { addressLookup } from "../adapters/address/index.js";
import { emailProvider } from "../adapters/email/index.js";
import { otpProvider, type OtpSendResult } from "../adapters/otp/index.js";
import { isDev } from "../config.js";
import { audit } from "../lib/audit.js";
import { canonicalCity } from "../lib/cities.js";
import { decrypt, encrypt, lookupHash, randomDigits, safeEqual } from "../lib/crypto.js";
import { SYSTEM, one, tx, type Db } from "../lib/db.js";
import { AppError, badRequest } from "../lib/errors.js";
import { checkSaudiIban } from "../lib/iban.js";
import { NOTIFY, notify } from "../lib/i18n.js";
import { log } from "../lib/logger.js";
import { normalizePhone } from "../lib/phone.js";
import { rateLimit } from "../lib/ratelimit.js";
import { maskContactInfo, maskEmail, maskPhone } from "../lib/redact.js";
import { REAUTH_MINUTES } from "../lib/sessions.js";
import { normalizeDigits, type Locale } from "../lib/text.js";
import { actorOf, localeOf, noStore, parse, requireReauth, requireUser } from "../http.js";
import { OTP_MAX_ATTEMPTS, OTP_TTL_MIN, codeEmail, emailCodeHash, emailLookup, normalizeEmail } from "./auth.js";

// The owner's private profile: saved delivery address, payout details, and adding a second way to
// sign in (an e-mail to a phone account, or a phone to an e-mail account), each proven with a code.
// Sign-in details and the payout account change only after a fresh code to the account's own e-mail or phone
// (POST /api/me/reauth/*). The account is told about each change, and payouts wait after an IBAN change.

/** Payouts to a newly set or changed IBAN wait this long, so a hijacked account can't redirect money unnoticed. */
export const PAYOUT_CHANGE_HOLD_HOURS = 72;

type SecurityChange = "email" | "phone" | "payout";

const ALERT_COPY: Record<SecurityChange, { en: [string, string]; ar: [string, string] }> = {
  email: {
    en: ["Your Walashy sign-in e-mail was changed", "The e-mail address you sign in to Walashy with was just changed."],
    ar: ["تم تغيير البريد الإلكتروني لحسابك في Walashy", "تم للتو تغيير البريد الإلكتروني الذي تسجّل به الدخول إلى Walashy."],
  },
  phone: {
    en: ["Your Walashy mobile number was changed", "The mobile number you sign in to Walashy with was just changed."],
    ar: ["تم تغيير رقم الجوال لحسابك في Walashy", "تم للتو تغيير رقم الجوال الذي تسجّل به الدخول إلى Walashy."],
  },
  payout: {
    en: ["Your Walashy payout account was changed", `The bank account (IBAN) your sales are paid to was just changed. Payouts wait ${PAYOUT_CHANGE_HOLD_HOURS} hours after a change.`],
    ar: ["تم تغيير حساب التحويل في Walashy", `تم للتو تغيير الحساب البنكي (الآيبان) الذي تُحوَّل إليه مبيعاتك. تنتظر التحويلات ${PAYOUT_CHANGE_HOLD_HOURS} ساعة بعد أي تغيير.`],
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
 * Tells the account about a change to how it signs in or gets paid: an in-app notification, and an e-mail to the
 * address it had before the change (so a takeover can't silence it). Returns the e-mail send, to run after commit.
 */
async function securityAlert(db: Db, userId: string, kind: SecurityChange, previousEmail: string | null): Promise<() => void> {
  const tpl = { email: NOTIFY.securityEmailChanged, phone: NOTIFY.securityPhoneChanged, payout: NOTIFY.securityPayoutChanged }[kind];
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

export type Address = {
  recipient: string;
  city: string;
  district: string;
  street: string;
  buildingNo: string;
  postalCode: string;
  additionalNo: string | null;
  shortCode: string | null;
  notes: string | null;
};

const text = (min: number, max: number) => z.string().transform((s) => s.trim().replace(/\s+/g, " ")).pipe(z.string().min(min).max(max));
const digits = (s: string) => normalizeDigits(s).replace(/\s/g, "");

function cleanAddress(raw: Record<string, string | null | undefined>): Address {
  const recipient = (raw.recipient ?? "").trim().replace(/\s+/g, " ");
  if (recipient.length < 3 || recipient.split(" ").length < 2) throw badRequest("Enter the recipient's first and last name.");
  const shortCode = normalizeDigits(raw.shortCode ?? "").replace(/\s/g, "").toUpperCase() || null;
  if (shortCode && !/^[A-Z]{4}\d{4}$/.test(shortCode)) throw badRequest("The short address is 4 letters and 4 numbers, like RRRD2929.");
  // Typed cities must come from the list; a smaller town from a National Address lookup is kept as SPL spells it.
  const rawCity = (raw.city ?? "").trim();
  const city = canonicalCity(rawCity) ?? (shortCode && rawCity.length >= 2 && rawCity.length <= 60 ? rawCity : null);
  if (!city) throw badRequest("Choose your city from the list.");
  const district = (raw.district ?? "").trim();
  if (district.length < 2) throw badRequest("Enter the district (neighbourhood).");
  const street = (raw.street ?? "").trim();
  if (street.length < 2) throw badRequest("Enter the street name.");
  const buildingNo = digits(raw.buildingNo ?? "");
  if (!/^\d{4}$/.test(buildingNo)) throw badRequest("The building number has 4 digits. It's on the blue plate on the building.");
  const postalCode = digits(raw.postalCode ?? "");
  if (!/^\d{5}$/.test(postalCode)) throw badRequest("The postal code has 5 digits.");
  const additionalNo = digits(raw.additionalNo ?? "") || null;
  if (additionalNo && !/^\d{4}$/.test(additionalNo)) throw badRequest("The additional number has 4 digits.");
  const notes = (raw.notes ?? "").trim() || null;
  for (const v of [recipient, district, street, notes ?? ""]) {
    if (maskContactInfo(v).masked) throw badRequest("Leave phone numbers and e-mail addresses out of the address.");
  }
  return { recipient, city, district, street, buildingNo, postalCode, additionalNo, shortCode, notes };
}

const addressBody = z.object({
  recipient: z.string().max(60),
  city: z.string().max(60),
  district: z.string().max(60),
  street: z.string().max(80),
  buildingNo: z.string().max(10),
  postalCode: z.string().max(10),
  additionalNo: z.string().max(10).nullish(),
  shortCode: z.string().max(12).nullish(),
  notes: z.string().max(120).nullish(),
});

export async function profileRoutes(app: FastifyInstance) {
  app.get("/api/me/profile", async (req, reply) => {
    noStore(reply);
    const u = requireUser(req);
    const row = await tx(actorOf(req), (db) => one(db, "SELECT address_enc, payout_enc, iban_last4 FROM users WHERE id = $1", [u.id]));
    const payout = row?.payout_enc ? (JSON.parse(decrypt(row.payout_enc)) as { holderName: string; iban: string; bankCode: string }) : null;
    return {
      address: row?.address_enc ? (JSON.parse(decrypt(row.address_enc)) as Address) : null,
      // The full IBAN never leaves the server again; the owner sees the bank and last 4 digits.
      payout: payout ? { holderName: payout.holderName, bankCode: payout.bankCode, ibanLast4: row!.iban_last4 } : null,
    };
  });

  // Short address → full National Address, as the person types the 8th character.
  app.get("/api/address/lookup", async (req, reply) => {
    noStore(reply);
    const u = requireUser(req);
    const { code } = parse(z.object({ code: z.string().max(12) }), req.query);
    const shortCode = normalizeDigits(code).replace(/\s/g, "").toUpperCase();
    if (!/^[A-Z]{4}\d{4}$/.test(shortCode)) throw badRequest("The short address is 4 letters and 4 numbers, like RRRD2929.");
    await rateLimit([{ key: `addr:lookup:${u.id}:10m`, max: 30, windowSec: 600 }], "Too many attempts. Try again later.");
    return addressLookup.lookup(shortCode, localeOf(req));
  });

  app.put("/api/me/address", async (req) => {
    const u = requireUser(req);
    const address = cleanAddress(parse(addressBody, req.body));
    await tx(actorOf(req), (db) => db.query("UPDATE users SET address_enc = $2, updated_at = now() WHERE id = $1", [u.id, encrypt(JSON.stringify(address))]));
    return { ok: true, address };
  });

  // A contact mobile for payment pages (Paylink needs one on the invoice). Not a sign-in method, so no code.
  app.put("/api/me/pay-mobile", async (req) => {
    const u = requireUser(req);
    const e164 = normalizePhone(parse(z.object({ mobile: z.string().min(6).max(24) }), req.body).mobile);
    await rateLimit([{ key: `paymobile:${u.id}:1h`, max: 10, windowSec: 3600 }], "Too many attempts. Try again later.");
    await tx(actorOf(req), async (db) => {
      await db.query("UPDATE users SET pay_mobile_enc = $2, updated_at = now() WHERE id = $1", [u.id, encrypt(e164)]);
      await audit(db, { actorId: u.id, actorType: "user", action: "user.pay_mobile_set", targetType: "user", targetId: u.id, details: { last4: e164.slice(-4) }, ip: req.ip, requestId: req.id });
    });
    return { ok: true, last4: e164.slice(-4) };
  });

  app.delete("/api/me/address", async (req) => {
    const u = requireUser(req);
    await tx(actorOf(req), (db) => db.query("UPDATE users SET address_enc = NULL, updated_at = now() WHERE id = $1", [u.id]));
    return { ok: true };
  });

  app.put("/api/me/payout", async (req) => {
    const u = requireReauth(req);
    const body = parse(z.object({ holderName: text(0, 80), iban: z.string().max(40), confirm: z.literal(true) }), req.body);
    if (body.holderName.length < 5 || body.holderName.split(" ").length < 2 || /\d/.test(body.holderName)) {
      throw badRequest("Enter the account holder's full name, as the bank has it.");
    }
    const check = checkSaudiIban(body.iban);
    if (!check.ok) {
      throw badRequest(check.reason === "format" ? "A Saudi IBAN starts with SA and has 24 characters." : "This IBAN doesn't add up. Check each digit against your bank app.");
    }
    const sendAlert = await tx(actorOf(req), async (db) => {
      await db.query("UPDATE users SET payout_enc = $2, iban_last4 = $3, payout_changed_at = now(), updated_at = now() WHERE id = $1", [
        u.id,
        encrypt(JSON.stringify({ holderName: body.holderName, iban: check.iban, bankCode: check.bankCode })),
        check.iban.slice(-4),
      ]);
      await audit(db, { actorId: u.id, actorType: "user", action: "user.payout_updated", targetType: "user", targetId: u.id, details: { last4: check.iban.slice(-4) }, ip: req.ip, requestId: req.id });
      return securityAlert(db, u.id, "payout", await currentEmail(db, u.id));
    });
    sendAlert();
    return { ok: true, holdHours: PAYOUT_CHANGE_HOLD_HOURS, payout: { holderName: body.holderName, bankCode: check.bankCode, ibanLast4: check.iban.slice(-4) } };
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
