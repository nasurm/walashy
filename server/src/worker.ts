import { hostname } from "node:os";
import { payments } from "./adapters/payments/index.js";
import { redeliverPending } from "./adapters/payments/sandbox.js";
import { shutdownOcr } from "./adapters/ai/ocr.js";
import { smsProvider } from "./adapters/sms/index.js";
import { config } from "./config.js";
import { decrypt } from "./lib/crypto.js";
import { SYSTEM, many, one, pool, tx } from "./lib/db.js";
import { NOTIFY, moneyVar, notify } from "./lib/i18n.js";
import { enqueue, type JobType } from "./lib/jobs.js";
import { log } from "./lib/logger.js";
import { getFees } from "./lib/money.js";
import { runExtraction } from "./modules/ai-pipeline.js";
import { BEST_ORDER, ELIGIBLE, acceptOffer, applyPaymentEvent, cancelCheckout, expireUnpaidOfferOrder, quoteOffer } from "./modules/commerce.js";
import { completeOrder } from "./modules/market.js";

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

  // New authorized offer, or a listing changed: notify sellers and run seller-enabled auto-accept rules.
  "offers.match": async (p) => {
    const listings = await tx(SYSTEM, (db) =>
      many(
        db,
        p.listingId
          ? "SELECT * FROM listings WHERE id = $1 AND status = 'active'"
          : "SELECT * FROM listings WHERE product_id = $1 AND status = 'active' ORDER BY published_at",
        [p.listingId ?? p.productId],
      ),
    );
    for (const l of listings) {
      const best = await tx(SYSTEM, async (db) => {
        const o = await one(db, `SELECT o.* FROM offers o, listings l WHERE l.id = $1 AND ${ELIGIBLE} ORDER BY ${BEST_ORDER} LIMIT 1`, [l.id]);
        return o ? { offer: o, quote: quoteOffer(o, l, await getFees(db)) } : null;
      });
      if (!best) continue;
      const rule =
        l.auto_accept_enabled &&
        best.quote.netPerUnitCents >= l.auto_accept_min_net_cents &&
        (!l.auto_accept_delivery_only || best.quote.fulfillment === "delivery") &&
        (!l.auto_accept_max_quantity || best.offer.quantity <= l.auto_accept_max_quantity);
      if (rule) {
        try {
          await acceptOffer({ listingId: l.id, offerId: best.offer.id, sellerId: l.seller_id, by: "auto_rule" });
          log.info({ listingId: l.id, offerId: best.offer.id }, "offer auto-accepted under seller rule");
          continue;
        } catch (err) {
          log.info({ listingId: l.id, err: (err as Error).message }, "auto-accept skipped");
        }
      }
      if (p.offerId && best.offer.id === p.offerId) {
        await tx(SYSTEM, (db) =>
          notify(db, l.seller_id, "offer.match", NOTIFY.offerMatch, { title: l.title, amount: moneyVar(best.offer.unit_price_cents, best.offer.currency) }, `/sell/${l.id}/offers`),
        );
      }
    }
  },

  "offers.expire": async (p) => {
    const ref = await tx(SYSTEM, async (db) => {
      const o = await one(
        db,
        "UPDATE offers SET status = 'expired', updated_at = now() WHERE id = $1 AND status IN ('active', 'pending_authorization') AND expires_at <= now() RETURNING payment_id",
        [p.offerId],
      );
      return o ? (await one(db, "SELECT provider_ref FROM payments WHERE id = $1", [o.payment_id]))?.provider_ref : null;
    });
    if (ref) await payments.cancel(ref);
  },

  "checkout.expire": async (p) => cancelCheckout(p.checkoutId, "reservation_expired"),

  // Pay-after-acceptance offers: the buyer's time to pay ran out.
  "orders.expire_unpaid": async (p) => expireUnpaidOfferOrder(p.orderId),

  // Catches missed webhooks: asks the provider for the truth and applies it as a synthetic event.
  "payments.reconcile": async () => {
    if (payments.isSandbox) await redeliverPending(30);
    const stale = await tx(SYSTEM, (db) =>
      many(db, "SELECT id, provider_ref, status, purpose FROM payments WHERE status IN ('created', 'authorized') AND provider_ref IS NOT NULL AND updated_at < now() - interval '2 minutes' LIMIT 100"),
    );
    for (const pay of stale) {
      const remote = await payments.retrieve(pay.provider_ref);
      if (!remote) continue;
      const map: Record<string, string> = { authorized: "payment.authorized", succeeded: "payment.succeeded", failed: "payment.failed", expired: "payment.expired", cancelled: "payment.cancelled" };
      const type = map[remote.status];
      if (!type || remote.status === pay.status) continue;
      await applyPaymentEvent({
        id: `reconcile:${pay.provider_ref}:${remote.status}`,
        type: type as any,
        created: Math.floor(Date.now() / 1000),
        data: { ref: pay.provider_ref, amount_cents: remote.amountCapturedCents || undefined, reason: "reconciled" },
      });
      log.info({ paymentId: pay.id, from: pay.status, to: remote.status }, "payment reconciled");
    }
  },

  "payouts.process": async () => {
    // Without a payout API (Paylink) due payouts stay pending: staff transfer to the seller and mark them paid.
    if (!payments.features.apiPayouts) return;
    const due = await tx(SYSTEM, (db) =>
      many(
        db,
        `UPDATE payouts SET status = 'in_transit', updated_at = now()
         WHERE id IN (SELECT po.id FROM payouts po JOIN orders o ON o.id = po.order_id
                      WHERE po.status = 'pending' AND po.available_at <= now() AND o.status = 'completed'
                      ORDER BY po.available_at LIMIT 50 FOR UPDATE OF po SKIP LOCKED)
         RETURNING id, seller_id, amount_cents, currency`,
      ),
    );
    for (const po of due) {
      try {
        await payments.payout({ payoutId: po.id, sellerId: po.seller_id, amountCents: po.amount_cents, currency: po.currency });
      } catch (err) {
        await tx(SYSTEM, (db) => db.query("UPDATE payouts SET status = 'pending', updated_at = now() WHERE id = $1 AND status = 'in_transit'", [po.id]));
        throw err;
      }
    }
  },

  "maintenance.prune": async () => {
    await tx(SYSTEM, async (db) => {
      await db.query("DELETE FROM rate_limits WHERE window_start < now() - interval '2 days'");
      await db.query("DELETE FROM otp_challenges WHERE created_at < now() - interval '2 days'");
      await db.query("DELETE FROM sessions WHERE expires_at < now() - interval '7 days' OR revoked_at < now() - interval '7 days'");
      await db.query("DELETE FROM jobs WHERE status = 'done' AND finished_at < now() - interval '7 days'");
      // Buyer protection window: orders sent 14+ days ago without a complaint complete automatically.
      const stale = await many(db, "SELECT * FROM orders WHERE status IN ('shipped', 'ready_for_pickup') AND shipped_at < now() - interval '14 days' LIMIT 100");
      for (const o of stale) await completeOrder(db, o);
    });
  },
};

const PERIODIC: { type: JobType; everySec: number }[] = [
  { type: "payments.reconcile", everySec: 60 },
  { type: "payouts.process", everySec: 300 },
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
  log.info({ worker: WORKER_ID, ai: config.AI_PROVIDER, payments: payments.name }, "worker started");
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
