import { hostname } from "node:os";
import { shutdownOcr } from "./adapters/ai/ocr.js";
import { smsProvider } from "./adapters/sms/index.js";
import { config } from "./config.js";
import { decrypt } from "./lib/crypto.js";
import { SYSTEM, one, pool, tx } from "./lib/db.js";
import { enqueue, type JobType } from "./lib/jobs.js";
import { log } from "./lib/logger.js";
import { runExtraction } from "./modules/ai-pipeline.js";
import { alertNewListing, alertPriceDrop, maintainListings } from "./modules/alerts.js";

const WORKER_ID = `${hostname()}:${process.pid}`;
const CONCURRENCY = 2;
const JOB_TIMEOUT_MS = 120_000;

type Handler = (payload: any) => Promise<void>;

export const handlers: Record<JobType, Handler> = {
  "ai.extract": async (p) => runExtraction(p.extractionId),

  "notify.sms": async (p) => {
    const u = await tx(SYSTEM, (db) => one(db, "SELECT phone_enc, locale FROM users WHERE id = $1 AND status = 'active'", [p.userId]));
    // Accounts registered by e-mail have no phone number.
    if (u?.phone_enc) await smsProvider.send(decrypt(u.phone_enc), u.locale === "ar" ? p.ar : p.en);
  },

  // A listing went live for the first time: saved-search alerts.
  "alerts.new_listing": async (p) => {
    const n = await alertNewListing(p.listingId);
    if (n) log.info({ listingId: p.listingId, alerts: n }, "saved-search alerts sent");
  },

  // A live listing got cheaper: tell the people who saved it.
  "alerts.price_drop": async (p) => {
    await alertPriceDrop(p.listingId, p.wasCents);
  },

  // Listing freshness: reminders before a listing expires, then expiry.
  "maintenance.listings": async () => {
    const r = await maintainListings();
    if (r.expired || r.reminded) log.info(r, "listing freshness");
  },

  "maintenance.prune": async () => {
    await tx(SYSTEM, async (db) => {
      await db.query("DELETE FROM rate_limits WHERE window_start < now() - interval '2 days'");
      await db.query("DELETE FROM otp_challenges WHERE created_at < now() - interval '2 days'");
      await db.query("DELETE FROM sessions WHERE expires_at < now() - interval '7 days' OR revoked_at < now() - interval '7 days'");
      await db.query("DELETE FROM jobs WHERE status = 'done' AND finished_at < now() - interval '7 days'");
      await db.query("DELETE FROM notifications WHERE read_at < now() - interval '90 days'");
    });
  },
};

const PERIODIC: { type: JobType; everySec: number }[] = [
  { type: "maintenance.listings", everySec: 900 },
  { type: "maintenance.prune", everySec: 3600 },
];

async function schedulePeriodic() {
  await tx(SYSTEM, async (db) => {
    for (const p of PERIODIC) {
      const slot = Math.floor(Date.now() / 1000 / p.everySec);
      await enqueue(db, p.type, {}, { dedupeKey: `periodic:${p.type}:${slot}`, maxAttempts: 1 });
    }
    // Re-queue jobs from crashed workers.
    await db.query("UPDATE jobs SET status = 'queued', locked_at = NULL, locked_by = NULL WHERE status = 'running' AND locked_at < now() - interval '10 minutes'");
  });
}

/** Claims and runs one job. Returns false when the queue is empty. */
export async function runOne(): Promise<boolean> {
  const job = await tx(SYSTEM, (db) =>
    one(
      db,
      `UPDATE jobs SET status = 'running', locked_at = now(), locked_by = $1, attempts = attempts + 1
       WHERE id = (SELECT id FROM jobs WHERE status = 'queued' AND run_at <= now() ORDER BY run_at, id LIMIT 1 FOR UPDATE SKIP LOCKED)
       RETURNING *`,
      [WORKER_ID],
    ),
  );
  if (!job) return false;
  const handler = handlers[job.type as JobType];
  try {
    if (!handler) throw new Error(`no handler for ${job.type}`);
    await Promise.race([
      handler(job.payload),
      new Promise((_, rej) => setTimeout(() => rej(new Error("job timed out")), JOB_TIMEOUT_MS).unref()),
    ]);
    await tx(SYSTEM, (db) => db.query("UPDATE jobs SET status = 'done', finished_at = now(), locked_at = NULL WHERE id = $1", [job.id]));
  } catch (err) {
    const message = (err as Error).message?.slice(0, 500) ?? "error";
    const final = job.attempts >= job.max_attempts;
    const backoffSec = Math.min(3600, 10 * 2 ** job.attempts);
    await tx(SYSTEM, (db) =>
      db.query(
        `UPDATE jobs SET status = $2, last_error = $3, locked_at = NULL, run_at = now() + make_interval(secs => $4),
           finished_at = CASE WHEN $2 = 'failed' THEN now() ELSE NULL END WHERE id = $1`,
        [job.id, final ? "failed" : "queued", message, backoffSec],
      ),
    );
    log.error({ jobId: job.id, type: job.type, attempt: job.attempts, final, err: message }, "job failed");
  }
  return true;
}

/** Runs queued jobs until none are ready (used by tests and the demo script). */
export async function drainJobs(max = 100) {
  for (let i = 0; i < max; i++) if (!(await runOne())) return;
}

async function main() {
  log.info({ worker: WORKER_ID, ai: config.AI_PROVIDER }, "worker started");
  let stopping = false;
  const stop = async () => {
    stopping = true;
    await shutdownOcr();
    await pool.end();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  let lastSchedule = 0;
  const lane = async () => {
    while (!stopping) {
      if (Date.now() - lastSchedule > 15_000) {
        lastSchedule = Date.now();
        await schedulePeriodic().catch((err) => log.error({ err: err.message }, "scheduling failed"));
      }
      const worked = await runOne().catch((err) => {
        log.error({ err: err.message }, "worker loop error");
        return false;
      });
      if (!worked) await new Promise((r) => setTimeout(r, 1000));
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, lane));
}

if (process.argv[1]?.match(/worker\.(ts|js)$/)) main();
