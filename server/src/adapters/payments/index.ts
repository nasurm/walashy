import { config } from "../../config.js";
import { SandboxPaymentProvider } from "./sandbox.js";
import type { PaymentProvider } from "./types.js";

export type { PaymentProvider, ProviderEvent } from "./types.js";

/**
 * Live providers are added here once the operating country, currency, fee model and provider
 * are confirmed (see README → "Before enabling live payments"). Until then only the clearly
 * labelled sandbox exists, and the UI shows a SANDBOX banner on every payment screen.
 */
function create(): PaymentProvider {
  switch (config.PAYMENT_PROVIDER) {
    case "sandbox":
      return new SandboxPaymentProvider();
  }
}

export const payments: PaymentProvider = create();
