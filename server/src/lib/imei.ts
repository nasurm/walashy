// IMEI checks. A phone's IMEI is 15 digits whose last digit is a Luhn check digit, so typos are caught here.
// There is no public Saudi registry of blocked IMEIs to query; what we can do is make sure the number is well formed
// and that the same phone isn't listed by two different sellers at once.

import { normalizeDigits } from "./text.js";

/** Digits only (Arabic-Indic digits accepted), or null if it isn't a valid 15-digit IMEI. */
export function parseImei(value: string): string | null {
  const d = normalizeDigits(value).replace(/[\s-]/g, "");
  if (!/^\d{15}$/.test(d)) return null;
  let sum = 0;
  for (let i = 0; i < 15; i++) {
    let n = Number(d[i]);
    if (i % 2 === 1) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
  }
  return sum % 10 === 0 ? d : null;
}
