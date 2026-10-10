import { config } from "../../config.js";
import { log } from "../../lib/logger.js";
import { maskPhone } from "../../lib/redact.js";

export interface SmsProvider {
  readonly name: string;
  send(toE164: string, body: string): Promise<void>;
}

/** Logs the message (with the number masked). Used in development and until a provider is configured. */
class LogSms implements SmsProvider {
  readonly name = "log";
  async send(toE164: string, body: string) {
    log.info({ to: maskPhone(toE164) }, `SMS (not sent, SMS_PROVIDER=log): ${body}`);
  }
}

class TwilioSms implements SmsProvider {
  readonly name = "twilio";
  async send(toE164: string, body: string) {
    const auth = "Basic " + Buffer.from(`${config.TWILIO_ACCOUNT_SID}:${config.TWILIO_AUTH_TOKEN}`).toString("base64");
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${config.TWILIO_ACCOUNT_SID}/Messages.json`, {
      method: "POST",
      headers: { Authorization: auth, "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ To: toE164, From: config.TWILIO_FROM_NUMBER ?? "", Body: body }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Twilio SMS error ${res.status}`);
  }
}

export const smsProvider: SmsProvider = config.SMS_PROVIDER === "twilio" ? new TwilioSms() : new LogSms();
