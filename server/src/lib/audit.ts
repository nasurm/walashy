import type { Db } from "./db.js";

export type AuditEntry = {
  actorId?: string | null;
  actorType: "user" | "staff" | "system" | "auto_rule";
  action: string;
  targetType?: string;
  targetId?: string;
  details?: Record<string, unknown>;
  ip?: string;
  requestId?: string;
};

/** Append-only audit trail (UPDATE/DELETE are blocked by a trigger and by grants). */
export async function audit(db: Db, e: AuditEntry): Promise<void> {
  await db.query(
    `INSERT INTO audit_log (actor_id, actor_type, action, target_type, target_id, details, ip, request_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [e.actorId ?? null, e.actorType, e.action, e.targetType ?? null, e.targetId ?? null, e.details ?? {}, e.ip ?? null, e.requestId ?? null],
  );
}
