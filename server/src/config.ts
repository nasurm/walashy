import { z } from "zod";

// Development-only fallbacks. Production refuses to start with any of these values.
const DEV_KEY = "ZGV2LW9ubHkta2V5LWRvLW5vdC11c2UtaW4tcHJvZCE="; // 32 bytes, base64 gitleaks:allow (development placeholder, refused in production)
const DEV_SECRET = "dev-only-secret-do-not-use-in-production";

const bool = z
  .union([z.boolean(), z.string()])
  .transform((v) => (typeof v === "boolean" ? v : ["1", "true", "yes", "on"].includes(v.toLowerCase())));

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  HOST: z.string().default("127.0.0.1"),
  PORT: z.coerce.number().int().default(8080),
  APP_ORIGIN: z.string().default("http://localhost:5173,http://localhost:8080"),
  PUBLIC_URL: z.string().default("http://localhost:8080"),
  // Number of reverse proxies in front of the app (e.g. 1 for ngrok or a load balancer), or false.
  // Only the last N hops of X-Forwarded-For are trusted, so clients can't spoof their IP.
  TRUST_PROXY: z
    .union([z.number(), z.string()])
    .transform((v) => (typeof v === "number" ? v : /^\d+$/.test(v) ? Number(v) : ["true", "1", "yes"].includes(v.toLowerCase()) ? 1 : 0))
    .default(0),
  // Where the sandbox provider delivers webhooks: always the API directly, never through a public tunnel.
  INTERNAL_API_URL: z.string().optional(),
  LOG_LEVEL: z.string().default("info"),

  DATABASE_URL: z.string().default("postgres://walashy_app:walashy_dev_app@127.0.0.1:5433/walashy"),
  MIGRATION_DATABASE_URL: z.string().default("postgres://walashy:walashy_dev_owner@127.0.0.1:5433/walashy"),
  APP_DB_USER: z.string().default("walashy_app"),
  DB_POOL_MAX: z.coerce.number().int().default(10),

  DATA_ENCRYPTION_KEY: z.string().default(DEV_KEY),
  LOOKUP_PEPPER: z.string().default(DEV_SECRET),
  MEDIA_SIGNING_KEY: z.string().default(DEV_SECRET),
  MEDIA_DIR: z.string().default("./data/media"),
  MAX_UPLOAD_MB: z.coerce.number().default(12),

  // off = no phone codes (sign in with e-mail); dev = codes shown on screen, development only.
  OTP_PROVIDER: z.enum(["dev", "twilio", "off"]).default("dev"),
  TWILIO_ACCOUNT_SID: z.string().optional(),
  TWILIO_AUTH_TOKEN: z.string().optional(),
  TWILIO_VERIFY_SERVICE_SID: z.string().optional(),
  SMS_PROVIDER: z.enum(["log", "twilio"]).default("log"),
  TWILIO_FROM_NUMBER: z.string().optional(),
  DEFAULT_COUNTRY_CODE: z.string().default("+966"),

  // Sign-in codes by e-mail. log = written to the log and shown on screen (development only).
  EMAIL_PROVIDER: z.enum(["log", "smtp"]).default("log"),
  SMTP_HOST: z.string().default("smtp.gmail.com"),
  // 465 = implicit TLS (SSL); 587 = STARTTLS. SMTP_SECURE defaults to true only for 465.
  SMTP_PORT: z.coerce.number().int().default(465),
  SMTP_SECURE: bool.optional(),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  EMAIL_FROM: z.string().optional(),

  PAYMENT_PROVIDER: z.enum(["sandbox", "paylink"]).default("sandbox"),
  SANDBOX_WEBHOOK_SECRET: z.string().default(DEV_SECRET),
  // Paylink (paylink.sa): API keys from my.paylink.sa → Settings. PAYLINK_WEBHOOK_SECRET is a long random
  // value we choose; it goes into the webhook's Authorization header in the Paylink portal.
  PAYLINK_API_ID: z.string().optional(),
  PAYLINK_SECRET_KEY: z.string().optional(),
  PAYLINK_ENV: z.enum(["live", "test"]).default("live"),
  PAYLINK_WEBHOOK_SECRET: z.string().optional(),
  // Offers without a card hold (Paylink): how long a buyer has to pay once the seller accepts.
  OFFER_PAYMENT_HOURS: z.coerce.number().int().min(1).max(72).default(24),
  // Payment methods the provider's page offers on your account, shown to buyers before they pay. Paylink accounts
  // can enable mada, visa_mastercard, apple_pay, stc_pay, tabby and tamara; list only the ones yours has switched on.
  PAYMENT_METHODS: z
    .string()
    .default("mada,visa_mastercard,apple_pay")
    .transform((v) => v.split(",").map((x) => x.trim()).filter((x) => ["mada", "visa_mastercard", "apple_pay", "stc_pay", "tabby", "tamara"].includes(x))),
  CURRENCY: z.string().length(3).default("SAR"),
  COUNTRY: z.string().length(2).default("SA"),
  PLATFORM_FEE_BPS: z.coerce.number().int().min(0).max(5000).default(500),
  PLATFORM_FEE_FIXED_CENTS: z.coerce.number().int().min(0).default(0),
  CHECKOUT_RESERVATION_MINUTES: z.coerce.number().int().default(15),
  PAYOUT_HOLD_DAYS: z.coerce.number().int().default(3),
  // Sent or ready-for-pickup orders complete on their own after this many days unless the buyer reported a problem.
  ORDER_AUTO_COMPLETE_DAYS: z.coerce.number().int().min(3).max(60).default(14),
  // Days past the listing's dispatch time before a buyer may cancel an order that hasn't been sent, for a full refund.
  SHIP_GRACE_DAYS: z.coerce.number().int().min(0).max(30).default(2),

  AI_PROVIDER: z.enum(["local", "claude", "off"]).default("local"),
  ANTHROPIC_API_KEY: z.string().optional(),
  AI_MODEL: z.string().default("claude-opus-5-5"),
  AI_EFFORT: z.enum(["low", "medium", "high"]).default("medium"),
  AI_TIMEOUT_MS: z.coerce.number().int().default(45_000),
  AI_DAILY_BUDGET_CENTS: z.coerce.number().int().default(500),
  AI_USER_DAILY_LIMIT: z.coerce.number().int().default(20),

  // Saudi National Address lookup by short address (e.g. RRRD2929). spl = Saudi Post (SPL) API; off = manual entry only.
  ADDRESS_LOOKUP: z.enum(["off", "spl"]).default("off"),
  SPL_API_KEY: z.string().optional(),
  SPL_API_URL: z.string().default("https://apina.address.gov.sa/NationalAddress/"),

  ADMIN_PHONE: z.string().optional(),
  ADMIN_EMAIL: z.string().optional(),
  // Support: a WhatsApp Business number shown to customers (international format, e.g. +9665XXXXXXXX), and an
  // inbox told about each new help request. Both optional.
  SUPPORT_WHATSAPP: z.string().regex(/^\+\d{8,15}$/).optional(),
  SUPPORT_NOTIFY_EMAIL: z.string().email().optional(),
  ERROR_WEBHOOK_URL: z.string().optional(),
  SERVE_WEB: bool.default(true),
  WEB_DIST: z.string().default("../web/dist"),
  // devices.json (models, colours, new prices) and images/ (real product photos). See device-library/README.md.
  DEVICE_LIBRARY_DIR: z.string().default("../device-library"),
});

export type Config = z.infer<typeof schema>;

function load(): Config {
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    console.error("Invalid environment configuration:", z.prettifyError(parsed.error));
    process.exit(1);
  }
  const cfg = parsed.data;
  if (cfg.NODE_ENV === "production") {
    const weak = (
      ["DATA_ENCRYPTION_KEY", "LOOKUP_PEPPER", "MEDIA_SIGNING_KEY", "SANDBOX_WEBHOOK_SECRET"] as const
    ).filter((k) => cfg[k] === DEV_KEY || cfg[k] === DEV_SECRET);
    if (weak.length) {
      console.error(`Refusing to start in production with development secrets: ${weak.join(", ")}`);
      process.exit(1);
    }
    if (cfg.OTP_PROVIDER === "dev") {
      console.error("Refusing to start in production with OTP_PROVIDER=dev (codes would be exposed).");
      process.exit(1);
    }
    if (cfg.EMAIL_PROVIDER === "log") {
      console.error("Refusing to start in production with EMAIL_PROVIDER=log (codes would be exposed).");
      process.exit(1);
    }
    // The sandbox's hosted page marks any order paid without money moving; Paylink's test mode takes no real money.
    if (cfg.PAYMENT_PROVIDER === "sandbox" || (cfg.PAYMENT_PROVIDER === "paylink" && cfg.PAYLINK_ENV === "test")) {
      console.error("Refusing to start in production with test payments (PAYMENT_PROVIDER=sandbox or PAYLINK_ENV=test).");
      process.exit(1);
    }
    // The development database passwords are in this repository; set POSTGRES_PASSWORD and APP_DB_PASSWORD.
    const devDb = (["DATABASE_URL", "MIGRATION_DATABASE_URL"] as const).filter((k) => /walashy_dev_(app|owner)@/.test(cfg[k]));
    if (devDb.length) {
      console.error(`Refusing to start in production with the development database passwords (${devDb.join(", ")}). See README: "Rotating the database passwords".`);
      process.exit(1);
    }
  }
  if (cfg.ADDRESS_LOOKUP === "spl" && !cfg.SPL_API_KEY) {
    console.error("ADDRESS_LOOKUP=spl needs SPL_API_KEY (free from the SPL developer portal).");
    process.exit(1);
  }
  if (cfg.EMAIL_PROVIDER === "smtp" && (!cfg.SMTP_USER || !cfg.SMTP_PASS)) {
    console.error("EMAIL_PROVIDER=smtp needs SMTP_USER and SMTP_PASS.");
    process.exit(1);
  }
  if (cfg.PAYMENT_PROVIDER === "paylink") {
    const missing = (["PAYLINK_API_ID", "PAYLINK_SECRET_KEY", "PAYLINK_WEBHOOK_SECRET"] as const).filter((k) => !cfg[k]);
    if (missing.length) {
      console.error(`PAYMENT_PROVIDER=paylink needs ${missing.join(", ")}.`);
      process.exit(1);
    }
    if ((cfg.PAYLINK_WEBHOOK_SECRET ?? "").length < 24) {
      console.error("PAYLINK_WEBHOOK_SECRET must be at least 24 characters (openssl rand -hex 24).");
      process.exit(1);
    }
  }
  if (Buffer.from(cfg.DATA_ENCRYPTION_KEY, "base64").length !== 32) {
    console.error("DATA_ENCRYPTION_KEY must be 32 bytes, base64-encoded (openssl rand -base64 32).");
    process.exit(1);
  }
  if (cfg.AI_PROVIDER === "claude" && !cfg.ANTHROPIC_API_KEY) {
    console.warn("AI_PROVIDER=claude but ANTHROPIC_API_KEY is not set; the SDK will try other credential sources.");
  }
  return cfg;
}

export const config = load();
export const isDev = config.NODE_ENV !== "production";
export const allowedOrigins = config.APP_ORIGIN.split(",").map((s) => s.trim()).filter(Boolean);
