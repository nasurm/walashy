import pino from "pino";
import { config } from "../config.js";
import { redactText } from "./redact.js";

// Structured JSON logs. Known-sensitive fields are removed by path; free-text messages are
// scrubbed of phone numbers, long digit runs (IMEI/card numbers) and e-mail addresses.
export const loggerOptions: pino.LoggerOptions = {
  level: config.NODE_ENV === "test" ? "silent" : config.LOG_LEVEL,
  redact: {
    paths: [
      "req.headers.cookie",
      "req.headers.authorization",
      'req.headers["x-sandbox-signature"]',
      'res.headers["set-cookie"]',
      "phone",
      "code",
      "token",
      "*.phone",
      "*.code",
      "*.token",
      "*.imei",
      "*.serial",
      "*.card",
    ],
    censor: "[redacted]",
  },
  hooks: {
    logMethod(args, method) {
      const scrubbed = args.map((a) => (typeof a === "string" ? redactText(a) : a));
      return method.apply(this, scrubbed as Parameters<typeof method>);
    },
  },
};

export const log = pino(loggerOptions);
