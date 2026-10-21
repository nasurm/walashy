/**
 * Checks a Paylink setup before going live, without moving money:
 *   1. signs in with PAYLINK_API_ID / PAYLINK_SECRET_KEY,
 *   2. creates a SAR 5 invoice, reads it back and cancels it,
 *   3. prints the hosted payment page so you can see which methods (mada, Apple Pay, STC Pay, Tabby, Tamara)
 *      your Paylink account offers,
 *   4. reminds you what to set in the Paylink portal (webhook URL and its Authorization header).
 *
 *   npm run paylink:check            uses the Paylink test environment (restpilot.paylink.sa); test keys needed
 *   npm run paylink:check -- --live  uses the live environment; the invoice is cancelled straight away
 *   npm run paylink:check -- --keep  leaves the test invoice open so you can pay it with a test card
 */
process.env.PAYLINK_ENV = process.argv.includes("--live") ? "live" : "test";
process.env.PAYMENT_PROVIDER = "paylink";

const { config } = await import("../src/config.js");
const { PaylinkPaymentProvider } = await import("../src/adapters/payments/paylink.js");

const keep = process.argv.includes("--keep") && config.PAYLINK_ENV === "test";
const p = new PaylinkPaymentProvider();
const ok = (m: string) => console.log(`  ✓ ${m}`);

console.log(`Paylink check (${config.PAYLINK_ENV} environment)\n`);
try {
  const paymentId = crypto.randomUUID();
  const created = await p.createCheckout({
    paymentId,
    amountCents: 500,
    currency: "SAR",
    captureMethod: "automatic",
    description: "Walashy setup check",
    returnUrl: "/orders",
    expiresAt: new Date(Date.now() + 3_600_000),
    customer: { name: "Walashy setup check", mobile: "+966500000000", email: null },
  });
  ok(`signed in and created invoice ${created.ref}`);
  const back = await p.retrieve(created.ref);
  ok(`read it back: ${back?.status ?? "not found"}`);
  console.log(`\n  Payment page: ${created.checkoutUrl}`);
  console.log("  Open it to see which payment methods your account shows (mada, Apple Pay, STC Pay, Tabby, Tamara).");
  if (keep) {
    console.log("  Left open (--keep): pay it with a Paylink test card, then check the webhook reached your server.\n");
  } else {
    await p.cancel(created.ref);
    ok("cancelled it again");
  }
  console.log(`
Next, in the Paylink portal (my.paylink.sa → Settings → Webhook):
  URL:            ${config.PUBLIC_URL.replace(/\/$/, "")}/api/webhooks/payments/paylink
  Authorization:  Bearer <PAYLINK_WEBHOOK_SECRET from your .env>
Then set PAYMENT_METHODS in .env to the methods your account shows, e.g. mada,visa_mastercard,apple_pay,stc_pay,tabby,tamara`);
} catch (err) {
  console.error(`\n  ✗ ${(err as Error).message}`);
  console.error("  Check PAYLINK_API_ID and PAYLINK_SECRET_KEY (test keys for the test environment, live keys with --live).");
  process.exitCode = 1;
}
