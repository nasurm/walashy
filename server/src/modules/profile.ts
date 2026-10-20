import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { emailProvider } from "../adapters/email/index.js";
import { otpProvider } from "../adapters/otp/index.js";
import { isDev } from "../config.js";
import { audit } from "../lib/audit.js";
import { encrypt, lookupHash, randomDigits, safeEqual } from "../lib/crypto.js";
import { SYSTEM, one, tx } from "../lib/db.js";
import { invalidateCatalog } from "../lib/cache.js";
import { AppError, badRequest, conflict } from "../lib/errors.js";
import { log } from "../lib/logger.js";
import { normalizePhone } from "../lib/phone.js";
import { rateLimit } from "../lib/ratelimit.js";
import { maskEmail, maskPhone } from "../lib/redact.js";
import { actorOf, localeOf, noStore, parse, requireUser } from "../http.js";
import { OTP_MAX_ATTEMPTS, OTP_TTL_MIN, codeEmail, emailCodeHash, emailLookup, normalizeEmail } from "./auth.js";

// The owner's private profile: how buyers may reach them directly (WhatsApp, calls), and adding a second way
// to sign in (an e-mail to a phone account, or a phone to an e-mail account), each proven with a code.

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

  // --- Add an e-mail address to the account ---
  app.post("/api/me/contact/email/send", async (req, reply) => {
    noStore(reply);
    const u = requireUser(req);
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
    if (taken && taken.id !== u.id) throw conflict("This e-mail is already linked to another Walashy account.");
    if (taken) throw badRequest("This e-mail is already on your account.");
    const code = randomDigits(6);
    try {
      await emailProvider.send({ to: email, ...codeEmail(code, localeOf(req)) });
    } catch (err) {
      log.error({ err: (err as Error).message, to: maskEmail(email) }, "contact e-mail failed");
      throw new AppError(503, "email_failed", "We couldn't send the e-mail right now. Try again in a minute.");
    }
    const ch = await tx(SYSTEM, (db) =>
      one<{ id: string }>(
        db,
        `INSERT INTO otp_challenges (email_hash, code_hash, provider, expires_at)
         VALUES ($1, $2, $3, now() + make_interval(mins => $4)) RETURNING id`,
        [eh, emailCodeHash(email, code), `email:${emailProvider.name}`, OTP_TTL_MIN],
      ),
    );
    return { challengeId: ch!.id, sentTo: email, ...(isDev && emailProvider.name === "log" ? { devCode: code } : {}) };
  });

  app.post("/api/me/contact/email/verify", async (req) => {
    const u = requireUser(req);
    const body = parse(z.object({ challengeId: z.uuid(), email: z.string().max(254), code: z.string().regex(/^\d{6}$/, "Enter the 6-digit code.") }), req.body);
    const email = normalizeEmail(body.email);
    const eh = emailLookup(email);
    await rateLimit([{ key: `otp:verify:email:${eh}:1h`, max: 10, windowSec: 3600 }], "Too many attempts. Request a new code later.");
    const ch = await tx(SYSTEM, (db) =>
      one(
        db,
        `UPDATE otp_challenges SET attempts = attempts + 1
         WHERE id = $1 AND email_hash = $2 AND consumed_at IS NULL AND expires_at > now() AND attempts < $3 RETURNING id, code_hash`,
        [body.challengeId, eh, OTP_MAX_ATTEMPTS],
      ),
    );
    if (!ch) throw badRequest("This code has expired or was tried too many times. Request a new code.");
    if (!safeEqual(emailCodeHash(email, body.code), ch.code_hash)) throw badRequest("That code isn't right. Check the e-mail and try again.");
    await tx(SYSTEM, async (db) => {
      await db.query("UPDATE otp_challenges SET consumed_at = now() WHERE id = $1", [ch.id]);
      const taken = await one(db, "SELECT id FROM users WHERE email_hash = $1 AND id <> $2", [eh, u.id]);
      if (taken) throw conflict("This e-mail is already linked to another Walashy account.");
      await db.query("UPDATE users SET email_hash = $2, email_enc = $3, updated_at = now() WHERE id = $1", [u.id, eh, encrypt(email)]);
      await audit(db, { actorId: u.id, actorType: "user", action: "user.email_added", targetType: "user", targetId: u.id, ip: req.ip, requestId: req.id });
    });
    return { ok: true };
  });

  // --- Add a mobile number to the account ---
  app.post("/api/me/contact/phone/send", async (req, reply) => {
    noStore(reply);
    const u = requireUser(req);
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
    if (taken && taken.id !== u.id) throw conflict("This number is already linked to another Walashy account.");
    if (taken) throw badRequest("This number is already on your account.");
    const sent = await otpProvider.send(e164);
    const ch = await tx(SYSTEM, (db) =>
      one<{ id: string }>(
        db,
        `INSERT INTO otp_challenges (phone_hash, code_hash, provider, expires_at)
         VALUES ($1, $2, $3, now() + make_interval(mins => $4)) RETURNING id`,
        [ph, sent.codeHash, otpProvider.name, OTP_TTL_MIN],
      ),
    );
    return { challengeId: ch!.id, sentTo: maskPhone(e164), ...(isDev && sent.devCode ? { devCode: sent.devCode } : {}) };
  });

  app.post("/api/me/contact/phone/verify", async (req) => {
    const u = requireUser(req);
    const body = parse(z.object({ challengeId: z.uuid(), phone: z.string().min(6).max(24), code: z.string().regex(/^\d{6}$/, "Enter the 6-digit code.") }), req.body);
    const e164 = normalizePhone(body.phone);
    const ph = lookupHash(e164);
    await rateLimit([{ key: `otp:verify:phone:${ph}:1h`, max: 10, windowSec: 3600 }], "Too many attempts. Request a new code later.");
    const ch = await tx(SYSTEM, (db) =>
      one(
        db,
        `UPDATE otp_challenges SET attempts = attempts + 1
         WHERE id = $1 AND phone_hash = $2 AND consumed_at IS NULL AND expires_at > now() AND attempts < $3 RETURNING id, code_hash`,
        [body.challengeId, ph, OTP_MAX_ATTEMPTS],
      ),
    );
    if (!ch) throw badRequest("This code has expired or was tried too many times. Request a new code.");
    if (!(await otpProvider.verify(e164, body.code, ch.code_hash))) throw badRequest("That code isn't right. Check the text message and try again.");
    await tx(SYSTEM, async (db) => {
      await db.query("UPDATE otp_challenges SET consumed_at = now() WHERE id = $1", [ch.id]);
      const taken = await one(db, "SELECT id FROM users WHERE phone_hash = $1 AND id <> $2", [ph, u.id]);
      if (taken) throw conflict("This number is already linked to another Walashy account.");
      await db.query("UPDATE users SET phone_hash = $2, phone_enc = $3, phone_last4 = $4, updated_at = now() WHERE id = $1", [u.id, ph, encrypt(e164), e164.slice(-4)]);
      await audit(db, { actorId: u.id, actorType: "user", action: "user.phone_added", targetType: "user", targetId: u.id, ip: req.ip, requestId: req.id });
    });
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
