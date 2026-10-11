import { normalizeDigits } from "./text.js";

// Redaction for logs and user-generated text. Phone numbers, IMEIs, serials, tokens and
// card-like numbers must never reach logs or other users. Arabic-Indic digits are normalised
// first, so "٠١٠١٢٣٤٥٦٧٨" is caught exactly like "01012345678".
const PHONE = /(?<!\w)(?:\+|00)?\d[\d\s().-]{7,}\d(?!\w)/g;
const LONG_DIGITS = /\b\d{12,19}\b/g; // IMEI (15), card numbers (13-19)
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/g;

export function maskPhone(e164: string): string {
  return e164.length > 4 ? "•".repeat(e164.length - 4) + e164.slice(-4) : "••••";
}

/** "nasser@example.com" → "n•••••@example.com" */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf("@");
  if (at < 1) return "••••";
  return email[0] + "•".repeat(Math.max(at - 1, 2)) + email.slice(at);
}

export function redactText(s: string): string {
  return normalizeDigits(s).replace(LONG_DIGITS, "[redacted]").replace(PHONE, "[redacted]").replace(EMAIL, "[redacted]");
}

/** Masks phone numbers and e-mail addresses typed into chat so contact details stay private. */
export function maskContactInfo(input: string): { text: string; masked: boolean } {
  let masked = false;
  // Only rewrite the message if something is found, so ordinary Arabic digits are left as typed.
  const s = normalizeDigits(input);
  const text = s
    .replace(LONG_DIGITS, () => {
      masked = true;
      return "[number hidden]";
    })
    .replace(PHONE, (m) => {
      if (m.replace(/\D/g, "").length < 8) return m; // prices, model numbers, years
      masked = true;
      return "[phone hidden]";
    })
    .replace(EMAIL, () => {
      masked = true;
      return "[email hidden]";
    });
  return masked ? { text, masked } : { text: input, masked };
}
