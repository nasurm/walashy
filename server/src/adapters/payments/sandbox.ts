import { config } from "../../config.js";
import { hmac, randomToken, safeEqual } from "../../lib/crypto.js";
import { SYSTEM, tx, type Db } from "../../lib/db.js";
import { log } from "../../lib/logger.js";
import type { PaymentProvider, ProviderEvent, ProviderEventType, ProviderFeatures, ProviderStatus } from "./types.js";

/**
 * SANDBOX payment provider — simulated, for local development and tests only.
 * It behaves like a hosted-checkout marketplace provider: a hosted payment page, manual capture
 * for offers, refunds, disputes, payouts, and HMAC-signed webhooks delivered to our endpoint.
 * No real money moves and no card details are collected.
 */
export const SIGNATURE_HEADER = "x-sandbox-signature";

type Deliver = (rawBody: string, signature: string) => Promise<boolean>;

let deliver: Deliver = async (rawBody, signature) => {
  try {
    const target = config.INTERNAL_API_URL ?? `http://127.0.0.1:${config.PORT}`;
    const res = await fetch(`${target}/api/webhooks/payments/sandbox`, {
      method: "POST",
      headers: { "content-type": "application/json", [SIGNATURE_HEADER]: signature },
      body: rawBody,
      signal: AbortSignal.timeout(10_000),
    });
    return res.ok;
  } catch (err) {
    log.warn({ err: (err as Error).message }, "sandbox webhook delivery failed; reconciliation will retry");
    return false;
  }
};

/** Tests replace the transport (e.g. with fastify.inject). */
export function setSandboxDeliverer(fn: Deliver) {
  deliver = fn;
}

export function signSandboxPayload(rawBody: string, at = Math.floor(Date.now() / 1000)): string {
  return `t=${at},v1=${hmac(config.SANDBOX_WEBHOOK_SECRET, `${at}.${rawBody}`)}`;
}

/** Records an event on the "provider side" and delivers it after the provider's transaction commits. */
async function emit(db: Db, type: ProviderEventType, data: ProviderEvent["data"]): Promise<ProviderEvent> {
  const event: ProviderEvent = { id: `evt_${randomToken(12)}`, type, created: Math.floor(Date.now() / 1000), data };
  await db.query("INSERT INTO sandbox_events (id, type, payload) VALUES ($1, $2, $3)", [event.id, type, event]);
  return event;
}

export async function deliverEvent(event: ProviderEvent): Promise<boolean> {
  const raw = JSON.stringify(event);
  const ok = await deliver(raw, signSandboxPayload(raw));
  await tx(SYSTEM, (db) =>
    db.query("UPDATE sandbox_events SET attempts = attempts + 1, delivered_at = CASE WHEN $2 THEN now() ELSE delivered_at END WHERE id = $1", [
      event.id,
      ok,
    ]),
  );
  return ok;
}

/** Runs provider-side work in its own transaction (like a remote API call), then delivers events. */
async function providerCall<T>(fn: (db: Db, out: ProviderEvent[]) => Promise<T>): Promise<T> {
  const events: ProviderEvent[] = [];
  const result = await tx(SYSTEM, (db) => fn(db, events));
  for (const e of events) await deliverEvent(e);
  return result;
}

/** Resends every event not yet acknowledged (used by the reconciliation job). */
export async function redeliverPending(olderThanSec = 30): Promise<number> {
  const rows = await tx(SYSTEM, (db) =>
    db.query(
      `SELECT payload FROM sandbox_events WHERE delivered_at IS NULL AND attempts < 20
       AND created_at < now() - make_interval(secs => $1) ORDER BY created_at LIMIT 50`,
      [olderThanSec],
    ),
  );
  let n = 0;
  for (const r of rows.rows) if (await deliverEvent(r.payload)) n++;
  return n;
}

/** Actions taken on the hosted sandbox page. */
export async function sandboxPageAction(ref: string, action: "approve" | "approve_fail_capture" | "decline" | "cancel") {
  return providerCall(async (db, out) => {
    const p = (await db.query("SELECT * FROM sandbox_payments WHERE ref = $1 FOR UPDATE", [ref])).rows[0];
    if (!p) return { ok: false, message: "Unknown sandbox payment." };
    if (p.status !== "open") return { ok: false, message: `This payment is already ${p.status}.`, returnUrl: p.return_url };
    if (new Date(p.expires_at) < new Date()) {
      await db.query("UPDATE sandbox_payments SET status = 'expired' WHERE ref = $1", [ref]);
      out.push(await emit(db, "payment.expired", { ref }));
      return { ok: false, message: "This checkout session expired.", returnUrl: p.return_url };
    }
    if (action === "decline" || action === "cancel") {
      const status = action === "decline" ? "failed" : "cancelled";
      await db.query("UPDATE sandbox_payments SET status = $2 WHERE ref = $1", [ref, status]);
      out.push(await emit(db, action === "decline" ? "payment.failed" : "payment.cancelled", {
        ref,
        reason: action === "decline" ? "card_declined (sandbox)" : "cancelled_by_customer",
      }));
      return { ok: true, returnUrl: p.return_url };
    }
    if (p.capture_method === "manual") {
      await db.query("UPDATE sandbox_payments SET status = 'authorized', fail_on_capture = $2 WHERE ref = $1", [
        ref,
        action === "approve_fail_capture",
      ]);
      out.push(await emit(db, "payment.authorized", { ref, amount_cents: p.amount_cents }));
    } else {
      await db.query("UPDATE sandbox_payments SET status = 'succeeded', amount_captured_cents = amount_cents WHERE ref = $1", [ref]);
      out.push(await emit(db, "payment.succeeded", { ref, amount_cents: p.amount_cents }));
    }
    return { ok: true, returnUrl: p.return_url };
  });
}

/** Admin/test helper: simulate a chargeback on a captured payment. */
export async function sandboxOpenDispute(ref: string, amountCents: number) {
  return providerCall(async (db, out) => {
    const dref = `dp_${randomToken(10)}`;
    out.push(await emit(db, "dispute.created", { ref, dispute_ref: dref, amount_cents: amountCents, reason: "product_not_received" }));
    return dref;
  });
}

export async function sandboxCloseDispute(ref: string, disputeRef: string, outcome: "won" | "lost") {
  return providerCall(async (db, out) => {
    out.push(await emit(db, "dispute.closed", { ref, dispute_ref: disputeRef, dispute_status: outcome }));
  });
}

export async function sandboxGetPayment(ref: string) {
  return tx(SYSTEM, async (db) => (await db.query("SELECT * FROM sandbox_payments WHERE ref = $1", [ref])).rows[0] ?? null);
}

export class SandboxPaymentProvider implements PaymentProvider {
  readonly name = "sandbox";
  readonly isSandbox = true;
  // Everything on by default; tests switch features off to exercise providers like Paylink.
  readonly features: ProviderFeatures = { hold: true, apiRefunds: true, apiPayouts: true, payerMobile: false };

  async createCheckout(p: Parameters<PaymentProvider["createCheckout"]>[0]) {
    const ref = `sbx_${randomToken(12)}`;
    await providerCall((db) =>
      db.query(
        `INSERT INTO sandbox_payments (ref, amount_cents, currency, capture_method, description, return_url, metadata, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [ref, p.amountCents, p.currency, p.captureMethod, p.description, p.returnUrl, { payment_id: p.paymentId }, p.expiresAt],
      ),
    );
    return { ref, checkoutUrl: `/sandbox/pay/${ref}` };
  }

  async capture(ref: string, amountCents: number) {
    return providerCall(async (db, out) => {
      const p = (await db.query("SELECT * FROM sandbox_payments WHERE ref = $1 FOR UPDATE", [ref])).rows[0];
      if (!p || p.status !== "authorized") return { ok: false, reason: `not capturable (${p?.status ?? "missing"})` };
      if (p.fail_on_capture || amountCents > p.amount_cents) {
        await db.query("UPDATE sandbox_payments SET status = 'failed' WHERE ref = $1", [ref]);
        out.push(await emit(db, "payment.failed", { ref, reason: "capture_declined (sandbox)" }));
        return { ok: false, reason: "capture_declined" };
      }
      await db.query("UPDATE sandbox_payments SET status = 'succeeded', amount_captured_cents = $2 WHERE ref = $1", [ref, amountCents]);
      out.push(await emit(db, "payment.succeeded", { ref, amount_cents: amountCents }));
      return { ok: true };
    });
  }

  async cancel(ref: string) {
    await providerCall(async (db, out) => {
      const r = await db.query(
        "UPDATE sandbox_payments SET status = 'cancelled' WHERE ref = $1 AND status IN ('open', 'authorized') RETURNING ref",
        [ref],
      );
      if (r.rowCount) out.push(await emit(db, "payment.cancelled", { ref, reason: "voided" }));
    });
  }

  async refund(ref: string, amountCents: number, refundId: string) {
    return providerCall(async (db, out) => {
      const p = (await db.query("SELECT * FROM sandbox_payments WHERE ref = $1 FOR UPDATE", [ref])).rows[0];
      const refundRef = `re_${randomToken(10)}`;
      if (!p || p.status !== "succeeded" || p.amount_refunded_cents + amountCents > p.amount_captured_cents) {
        out.push(await emit(db, "refund.failed", { ref, refund_id: refundId, refund_ref: refundRef, reason: "not refundable" }));
      } else {
        await db.query("UPDATE sandbox_payments SET amount_refunded_cents = amount_refunded_cents + $2 WHERE ref = $1", [ref, amountCents]);
        out.push(await emit(db, "refund.succeeded", { ref, refund_id: refundId, refund_ref: refundRef, amount_cents: amountCents }));
      }
      return { refundRef };
    });
  }

  async payout(p: { payoutId: string; amountCents: number }) {
    return providerCall(async (db, out) => {
      const payoutRef = `po_${randomToken(10)}`;
      out.push(await emit(db, "payout.paid", { ref: payoutRef, payout_id: p.payoutId, payout_ref: payoutRef, amount_cents: p.amountCents }));
      return { payoutRef };
    });
  }

  async retrieve(ref: string) {
    const p = await sandboxGetPayment(ref);
    if (!p) return null;
    let status = p.status as ProviderStatus;
    if (status === "open" && new Date(p.expires_at) < new Date()) status = "expired";
    return { status, amountCapturedCents: p.amount_captured_cents };
  }

  verifyWebhook(rawBody: string, headers: Record<string, string | string[] | undefined>): ProviderEvent {
    const header = String(headers[SIGNATURE_HEADER] ?? "");
    const parts = Object.fromEntries(header.split(",").map((kv) => kv.split("=") as [string, string]));
    const t = Number(parts.t);
    if (!t || !parts.v1) throw new Error("missing signature");
    if (Math.abs(Date.now() / 1000 - t) > 300) throw new Error("signature timestamp outside tolerance");
    if (!safeEqual(hmac(config.SANDBOX_WEBHOOK_SECRET, `${t}.${rawBody}`), parts.v1)) throw new Error("bad signature");
    return JSON.parse(rawBody) as ProviderEvent;
  }
}
