import type { Db } from "./db.js";

export type JobType =
  | "ai.extract"
  | "notify.sms"
  | "alerts.new_listing"
  | "alerts.price_drop"
  | "maintenance.prune"
  | "maintenance.listings";

/** Enqueue inside the caller's transaction, so a job exists only if the change it reacts to committed. */
export async function enqueue(
  db: Db,
  type: JobType,
  payload: Record<string, unknown> = {},
  opts: { runAt?: Date; dedupeKey?: string; maxAttempts?: number } = {},
): Promise<void> {
  await db.query(
    `INSERT INTO jobs (type, payload, run_at, dedupe_key, max_attempts) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT DO NOTHING`,
    [type, payload, opts.runAt ?? new Date(), opts.dedupeKey ?? null, opts.maxAttempts ?? 5],
  );
}
