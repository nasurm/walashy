import { config } from "../../config.js";
import { safeEqual } from "../../lib/crypto.js";
import { log } from "../../lib/logger.js";
import type { PaymentProvider, ProviderEvent, ProviderStatus } from "./types.js";

/**
 * Paylink (paylink.sa), a Saudi gateway: hosted invoices paid by mada, Visa/Mastercard, Apple Pay, STC Pay,
 * Tabby and Tamara. Docs: https://developer.paylink.sa/docs/payment-getting-started
 *
 * What it doesn't do, and how the marketplace copes (see `features`):
 * - No authorize-then-capture: offers are paid after the seller accepts, not held upfront.
 * - Refunds are made in the Paylink dashboard (the refund API is for Paylink partners); staff confirm them here.
 * - No payouts: staff transfer to the seller's IBAN and mark the payout paid.
 * - Webhooks aren't signed: the call must carry our secret in its Authorization header, and the invoice is
 *   then fetched from Paylink, so a forged or replayed body can't mark anything paid.
 */
const BASE = config.PAYLINK_ENV === "live" ? "https://restapi.paylink.sa" : "https://restpilot.paylink.sa";
const MIN_AMOUNT_CENTS = 500; // Paylink's minimum invoice is SAR 5.00

let token: { value: string; until: number } | null = null;

async function authToken(force = false): Promise<string> {
  if (!force && token && token.until > Date.now()) return token.value;
  const res = await fetch(`${BASE}/api/auth`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ apiId: config.PAYLINK_API_ID, secretKey: config.PAYLINK_SECRET_KEY, persistToken: true }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Paylink auth failed (HTTP ${res.status})`);
  const body = (await res.json()) as { id_token?: string };
  if (!body.id_token) throw new Error("Paylink auth returned no token");
  // Persistent tokens last 30 hours; renew well before.
  token = { value: body.id_token, until: Date.now() + 24 * 3_600_000 };
  return token.value;
}

/** Calls the Paylink API, signing in again once if the token was rejected. */
async function call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<{ status: number; data: T }> {
  for (const retry of [false, true]) {
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: { Authorization: `Bearer ${await authToken(retry)}`, "Content-Type": "application/json", Accept: "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    if (res.status === 401 && !retry) continue;
    const text = await res.text();
    let data: any;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { detail: text.slice(0, 200) };
    }
    return { status: res.status, data };
  }
  throw new Error("unreachable");
}

const sar = (cents: number) => Math.round(cents) / 100;

/** Paylink expects a local Saudi mobile (05XXXXXXXX); other numbers are sent as international digits. */
export function paylinkMobile(e164: string): string {
  const digits = e164.replace(/\D/g, "");
  if (/^9665\d{8}$/.test(digits)) return `0${digits.slice(3)}`;
  return digits;
}

type Invoice = { transactionNo?: string; url?: string; orderStatus?: string; amount?: number; success?: boolean; detail?: string; title?: string };

function statusOf(inv: Invoice): ProviderStatus {
  switch ((inv.orderStatus ?? "").toLowerCase()) {
    case "paid":
      return "succeeded";
    case "canceled":
    case "cancelled":
      return "cancelled";
    default:
      return "open";
  }
}

export class PaylinkPaymentProvider implements PaymentProvider {
  readonly name = "paylink";
  readonly isSandbox = config.PAYLINK_ENV === "test";
  readonly features = { hold: false, apiRefunds: false, apiPayouts: false, payerMobile: true };

  async createCheckout(p: Parameters<PaymentProvider["createCheckout"]>[0]) {
    if (p.captureMethod === "manual") throw new Error("Paylink can't hold a payment for later capture");
    if (p.amountCents < MIN_AMOUNT_CENTS) throw new Error("Paylink's minimum payment is SAR 5");
    if (!p.customer?.mobile) throw new Error("Paylink needs the payer's mobile number");
    const back = `${config.PUBLIC_URL.replace(/\/$/, "")}${p.returnUrl}`;
    const { status, data } = await call<Invoice>("POST", "/api/addInvoice", {
      orderNumber: p.paymentId,
      amount: sar(p.amountCents),
      currency: p.currency,
      callBackUrl: back,
      cancelUrl: back,
      clientName: p.customer.name.slice(0, 60) || "Walashy buyer",
      clientMobile: paylinkMobile(p.customer.mobile),
      clientEmail: p.customer.email ?? undefined,
      products: [{ title: p.description.slice(0, 100), price: sar(p.amountCents), qty: 1 }],
      note: `Walashy payment ${p.paymentId}`,
    });
    if (status >= 300 || !data?.transactionNo || !data.url) throw new Error(`Paylink addInvoice failed (HTTP ${status}): ${data?.detail ?? data?.title ?? "no invoice"}`);
    return { ref: String(data.transactionNo), checkoutUrl: data.url };
  }

  async capture() {
    return { ok: false, reason: "Paylink has no capture" };
  }

  async cancel(ref: string) {
    const { status, data } = await call<{ success?: boolean }>("POST", "/api/cancelInvoice", { transactionNo: ref });
    if (status >= 300 || data?.success === false) log.warn({ ref, status }, "Paylink cancelInvoice declined (it may already be paid or cancelled)");
  }

  async refund(): Promise<{ refundRef: string }> {
    throw new Error("Paylink refunds are made in the Paylink dashboard");
  }

  async payout(): Promise<{ payoutRef: string }> {
    throw new Error("Paylink has no payouts; transfer to the seller and mark it paid");
  }

  async retrieve(ref: string) {
    const { status, data } = await call<Invoice>("GET", `/api/getInvoice/${encodeURIComponent(ref)}`);
    if (status === 404) return null;
    if (status >= 300 || !data) throw new Error(`Paylink getInvoice failed (HTTP ${status})`);
    const s = statusOf(data);
    return { status: s, amountCapturedCents: s === "succeeded" ? Math.round((data.amount ?? 0) * 100) : 0 };
  }

  async verifyWebhook(rawBody: string, headers: Record<string, string | string[] | undefined>): Promise<ProviderEvent> {
    const auth = String(headers.authorization ?? "");
    if (!safeEqual(auth, `Bearer ${config.PAYLINK_WEBHOOK_SECRET}`)) throw new Error("bad webhook authorization");
    const body = JSON.parse(rawBody) as { transactionNo?: string | number };
    if (!body.transactionNo) throw new Error("webhook without transactionNo");
    const ref = String(body.transactionNo);
    // The body only says which invoice changed; its state comes from Paylink itself.
    const remote = await this.retrieve(ref);
    if (!remote) throw new Error("unknown Paylink invoice");
    const type = remote.status === "succeeded" ? "payment.succeeded" : remote.status === "cancelled" ? "payment.cancelled" : null;
    if (!type) throw new Error("invoice not settled yet");
    return {
      id: `paylink:${ref}:${remote.status}`,
      type,
      created: Math.floor(Date.now() / 1000),
      data: { ref, amount_cents: remote.amountCapturedCents || undefined },
    };
  }
}
