import { config } from "../../config.js";
import { hmac, randomDigits, safeEqual } from "../../lib/crypto.js";
import { AppError } from "../../lib/errors.js";
import { log } from "../../lib/logger.js";
import { maskPhone } from "../../lib/redact.js";

export type OtpSendResult = { codeHash: string | null; devCode?: string };

export interface OtpProvider {
  readonly name: string;
  /** Sends a one-time code. Returns a hash to store when the code is generated locally. */
  send(phoneE164: string): Promise<OtpSendResult>;
  verify(phoneE164: string, code: string, codeHash: string | null): Promise<boolean>;
}

/**
 * Development only. The code is logged and returned to the client so the flow can be tested
 * without an SMS provider. config.ts refuses to start production with this provider.
 */
class DevOtpProvider implements OtpProvider {
  readonly name = "dev";
  async send(phoneE164: string): Promise<OtpSendResult> {
    const code = randomDigits(6);
    log.info({ phone: maskPhone(phoneE164) }, `DEV OTP for ${maskPhone(phoneE164)}: ${code.split("").join(" ")}`);
    return { codeHash: hmac(config.LOOKUP_PEPPER, `${phoneE164}:${code}`), devCode: code };
  }
  async verify(phoneE164: string, code: string, codeHash: string | null): Promise<boolean> {
    return !!codeHash && safeEqual(hmac(config.LOOKUP_PEPPER, `${phoneE164}:${code}`), codeHash);
  }
}

/** Twilio Verify: Twilio generates, sends and checks the code; we never see it. */
class TwilioVerifyProvider implements OtpProvider {
  readonly name = "twilio";
  private base = `https://verify.twilio.com/v2/Services/${config.TWILIO_VERIFY_SERVICE_SID}`;
  private auth = "Basic " + Buffer.from(`${config.TWILIO_ACCOUNT_SID}:${config.TWILIO_AUTH_TOKEN}`).toString("base64");

  private async post(path: string, body: Record<string, string>) {
    const res = await fetch(this.base + path, {
      method: "POST",
      headers: { Authorization: this.auth, "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(body),
      signal: AbortSignal.timeout(10_000),
    });
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) throw new Error(`Twilio Verify error ${res.status}: ${json.code ?? ""}`);
    return json;
  }
  async send(phoneE164: string): Promise<OtpSendResult> {
    await this.post("/Verifications", { To: phoneE164, Channel: "sms" });
    return { codeHash: null };
  }
  async verify(phoneE164: string, code: string): Promise<boolean> {
    const r = await this.post("/VerificationCheck", { To: phoneE164, Code: code });
    return r.status === "approved";
  }
}

/** Phone codes switched off (no SMS provider yet): people sign in with e-mail. */
class OffOtpProvider implements OtpProvider {
  readonly name = "off";
  async send(): Promise<OtpSendResult> {
    throw new AppError(503, "phone_signin_off", "Signing in with a phone number isn't available right now. Use your e-mail instead.");
  }
  async verify() {
    return false;
  }
}

export const otpProvider: OtpProvider =
  config.OTP_PROVIDER === "twilio" ? new TwilioVerifyProvider() : config.OTP_PROVIDER === "off" ? new OffOtpProvider() : new DevOtpProvider();
