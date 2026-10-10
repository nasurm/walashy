import { config } from "../config.js";
import { badRequest } from "./errors.js";
import { normalizeDigits } from "./text.js";

/** Normalises user input to E.164. Accepts +<country><number>, 00<country><number>, or a local number. */
export function normalizePhone(input: string): string {
  const trimmed = normalizeDigits(input).trim().replace(/[\s().\u200e\u200f-]/g, "");
  let e164: string;
  if (trimmed.startsWith("+")) e164 = trimmed;
  else if (trimmed.startsWith("00")) e164 = "+" + trimmed.slice(2);
  else e164 = config.DEFAULT_COUNTRY_CODE + trimmed.replace(/^0+/, "");
  if (!/^\+[1-9]\d{7,14}$/.test(e164)) throw badRequest("Enter a valid mobile number, including the country code.");
  return e164;
}
