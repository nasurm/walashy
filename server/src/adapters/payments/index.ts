import { config } from "../../config.js";
import { PaylinkPaymentProvider } from "./paylink.js";
import { SandboxPaymentProvider } from "./sandbox.js";
import type { PaymentProvider } from "./types.js";

export type { PaymentProvider, ProviderEvent, ProviderFeatures } from "./types.js";

/**
 * sandbox: simulated, for development and tests (the UI shows a SANDBOX banner on payment screens).
 * paylink: real payments in Saudi Arabia through Paylink.
 */
function create(): PaymentProvider {
  switch (config.PAYMENT_PROVIDER) {
    case "sandbox":
      return new SandboxPaymentProvider();
    case "paylink":
      return new PaylinkPaymentProvider();
  }
}

export const payments: PaymentProvider = create();
