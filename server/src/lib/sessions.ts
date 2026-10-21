import { randomToken, sha256 } from "./crypto.js";
import { SYSTEM, tx } from "./db.js";
import type { SessionUser } from "../http.js";

export const SESSION_COOKIE = "wsid";
export const SESSION_DAYS = 30;
/** Staff sessions end after this long without a request, and their MFA must be redone this often. */
export const STAFF_IDLE_MINUTES = 120;
export const STAFF_MFA_HOURS = 12;
/** How long a fresh code (re-check) unlocks changing sign-in details or the number buyers are sent to. */
export const REAUTH_MINUTES = 10;

export async function createSession(userId: string, ip: string, userAgent: string | undefined): Promise<string> {
  const token = randomToken(32);
  await tx(SYSTEM, (db) =>
    db.query(
      `INSERT INTO sessions (token_hash, user_id, ip, user_agent, expires_at)
       VALUES ($1, $2, $3, $4, now() + make_interval(days => $5))`,
      [sha256(token), userId, ip, (userAgent ?? "").slice(0, 200), SESSION_DAYS],
    ),
  );
  return token;
}

export async function loadSession(token: string | undefined): Promise<SessionUser | null> {
  if (!token || token.length > 100) return null;
  return tx(SYSTEM, async (db) => {
    const r = await db.query(
      `UPDATE sessions s SET last_seen_at = now()
       FROM users u
       WHERE s.token_hash = $1 AND s.user_id = u.id AND s.revoked_at IS NULL AND s.expires_at > now() AND u.status = 'active'
         AND (u.staff_role IS NULL OR s.last_seen_at > now() - make_interval(mins => $2))
       RETURNING s.id AS session_id, u.id, u.display_name, u.staff_role, u.totp_enabled, u.seller_status, u.locale,
         coalesce(s.mfa_verified AND s.mfa_verified_at > now() - make_interval(hours => $3), false) AS mfa_verified,
         coalesce(s.reauth_at > now() - make_interval(mins => $4), false) AS reauth_fresh`,
      [sha256(token), STAFF_IDLE_MINUTES, STAFF_MFA_HOURS, REAUTH_MINUTES],
    );
    const row = r.rows[0];
    if (!row) return null;
    return {
      id: row.id,
      sessionId: row.session_id,
      displayName: row.display_name,
      staffRole: row.staff_role,
      mfaVerified: row.mfa_verified,
      reauthFresh: row.reauth_fresh,
      totpEnabled: row.totp_enabled,
      sellerStatus: row.seller_status,
      locale: row.locale,
    };
  });
}

export async function revokeSession(sessionId: string) {
  await tx(SYSTEM, (db) => db.query("UPDATE sessions SET revoked_at = now() WHERE id = $1", [sessionId]));
}
