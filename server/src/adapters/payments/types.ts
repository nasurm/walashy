export type ProviderEventType =
  | "payment.authorized"
  | "payment.succeeded"
  | "payment.failed"
  | "payment.expired"
  | "payment.cancelled"
  | "refund.succeeded"
  | "refund.failed"
  | "dispute.created"
  | "dispute.closed"
  | "payout.paid"
  | "payout.failed";

export type ProviderEvent = {
  id: string;
  type: ProviderEventType;
  created: number;
  data: {
    ref: string;
    amount_cents?: number;
    reason?: string;
    refund_id?: string;
    refund_ref?: string;
    dispute_ref?: string;
    dispute_status?: "won" | "lost";
    payout_id?: string;
    payout_ref?: string;
  };
};

export type ProviderStatus = "open" | "authorized" | "succeeded" | "failed" | "expired" | "cancelled";

/**
 * Everything the marketplace needs from a payment provider. Implementations must use hosted
 * checkout (card data never touches our servers) and signed webhooks. Never call these while
 * holding database row locks: a provider may deliver a webhook before the call returns.
 */
export type ProviderFeatures = {
  /** Can authorize now and capture later (offers hold the buyer's card until a seller accepts). */
  hold: boolean;
  /** Refunds go through the API; otherwise staff refund in the provider's dashboard and confirm here. */
  apiRefunds: boolean;
  /** Seller payouts go through the API; otherwise staff transfer to the seller's IBAN and mark them paid. */
  apiPayouts: boolean;
  /** The invoice needs the payer's mobile number, so buyers without one are asked to add it first. */
  payerMobile: boolean;
};

export interface PaymentProvider {
  readonly name: string;
  readonly isSandbox: boolean;
  readonly features: ProviderFeatures;
  createCheckout(p: {
    paymentId: string;
    amountCents: number;
    currency: string;
    captureMethod: "automatic" | "manual";
    description: string;
    /** A path on our site (e.g. /checkout/123); providers that need absolute URLs prefix PUBLIC_URL. */
    returnUrl: string;
    expiresAt: Date;
    /** Who pays: some providers require the payer's name and mobile on the invoice. */
    customer?: { name: string; mobile?: string | null; email?: string | null };
  }): Promise<{ ref: string; checkoutUrl: string }>;
  /** Captures a previously authorized (manual-capture) payment. */
  capture(ref: string, amountCents: number): Promise<{ ok: boolean; reason?: string }>;
  /** Voids an authorization or expires an unpaid session. */
  cancel(ref: string): Promise<void>;
  refund(ref: string, amountCents: number, refundId: string): Promise<{ refundRef: string }>;
  payout(p: { payoutId: string; sellerId: string; amountCents: number; currency: string }): Promise<{ payoutRef: string }>;
  /** For reconciliation when a webhook was missed. */
  retrieve(ref: string): Promise<{ status: ProviderStatus; amountCapturedCents: number } | null>;
  /**
   * Verifies the webhook and returns the event, or throws. Providers without signed payloads confirm
   * the payment with their API before returning, so the body is never trusted on its own.
   */
  verifyWebhook(rawBody: string, headers: Record<string, string | string[] | undefined>): ProviderEvent | Promise<ProviderEvent>;
}
