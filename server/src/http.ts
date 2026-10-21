import type { FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Actor } from "./lib/db.js";
import { pickLocale, type Locale } from "./lib/text.js";
import { AppError, badRequest, forbidden, unauthorized } from "./lib/errors.js";

export type SessionUser = {
  id: string;
  sessionId: string;
  displayName: string;
  staffRole: "moderator" | "support" | "finance" | "admin" | null;
  mfaVerified: boolean;
  /** A code was re-entered in this session within the last few minutes (see requireReauth). */
  reauthFresh: boolean;
  totpEnabled: boolean;
  sellerStatus: string;
  locale: Locale;
};

declare module "fastify" {
  interface FastifyRequest {
    user: SessionUser | null;
    rawBody?: string;
  }
}

/** RLS identity for this request. Staff powers apply only after MFA in this session. */
export function actorOf(req: FastifyRequest): Actor {
  if (!req.user) return { kind: "anon" };
  return { kind: "user", userId: req.user.id, staffRole: req.user.mfaVerified ? req.user.staffRole : null };
}

/** The signed-in user's saved language, else the app's X-Locale header, else Accept-Language. */
export function localeOf(req: FastifyRequest): Locale {
  if (req.user) return req.user.locale;
  return pickLocale((req.headers["x-locale"] as string) ?? req.headers["accept-language"]);
}

export function requireUser(req: FastifyRequest): SessionUser {
  if (!req.user) throw unauthorized();
  return req.user;
}

export type StaffRole = NonNullable<SessionUser["staffRole"]>;

export function requireStaff(req: FastifyRequest, roles: StaffRole[] = ["moderator", "support", "finance", "admin"]): SessionUser {
  const u = requireUser(req);
  if (!u.staffRole || !roles.includes(u.staffRole)) throw forbidden("This area is for Walashy staff.");
  if (!u.mfaVerified) throw forbidden("Verify with your authenticator app to continue.");
  return u;
}

/** Changing sign-in details or the payout account needs a fresh code to the account's own e-mail or phone. */
export function requireReauth(req: FastifyRequest): SessionUser {
  const u = requireUser(req);
  if (!u.reauthFresh) throw new AppError(403, "reauth_required", "For your security, confirm it's you with a code first.");
  return u;
}

export function parse<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  const r = schema.safeParse(data);
  if (!r.success) {
    const first = r.error.issues[0];
    const field = first?.path.join(".");
    throw badRequest(field ? `${field}: ${first.message}` : (first?.message ?? "Invalid request."), r.error.issues);
  }
  return r.data;
}

export function noStore(reply: FastifyReply) {
  reply.header("Cache-Control", "private, no-store");
}

export const uuid = z.uuid();
export const idParam = z.object({ id: z.uuid() });
