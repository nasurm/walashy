import { randomToken, sha256 } from "./crypto.js";
import { SYSTEM, tx } from "./db.js";
import type { SessionUser } from "../http.js";

export const SESSION_COOKIE = "wsid";
export const SESSION_DAYS = 30;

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
       RETURNING s.id AS session_id, s.mfa_verified, u.id, u.display_name, u.staff_role, u.totp_enabled, u.seller_status, u.locale`,
      [sha256(token)],
    );
    const row = r.rows[0];
    if (!row) return null;
    return {
      id: row.id,
      sessionId: row.session_id,
      displayName: row.display_name,
      staffRole: row.staff_role,
      mfaVerified: row.mfa_verified,
      totpEnabled: row.totp_enabled,
      sellerStatus: row.seller_status,
      locale: row.locale,
    };
  });
}

export async function revokeSession(sessionId: string) {
  await tx(SYSTEM, (db) => db.query("UPDATE sessions SET revoked_at = now() WHERE id = $1", [sessionId]));
}
