import { normalizeDigits } from "./text.js";

// Saudi IBANs: "SA" + 2 check digits + 2-digit bank code + 18-digit account number (24 characters).
// The ISO 13616 mod-97 check catches nearly every mistyped or swapped digit before money is sent.

/** Bank code (IBAN characters 5–6) → bank. Unknown codes are still accepted if the checksum is right. */
export const SA_BANKS: Record<string, { en: string; ar: string }> = {
  "05": { en: "Alinma Bank", ar: "مصرف الإنماء" },
  "10": { en: "Saudi National Bank", ar: "البنك الأهلي السعودي" },
  "15": { en: "Bank AlBilad", ar: "بنك البلاد" },
  "20": { en: "Riyad Bank", ar: "بنك الرياض" },
  "30": { en: "Arab National Bank", ar: "البنك العربي الوطني" },
  "40": { en: "Saudi National Bank", ar: "البنك الأهلي السعودي" },
  "45": { en: "Saudi Awwal Bank", ar: "البنك السعودي الأول" },
  "50": { en: "Saudi Awwal Bank", ar: "البنك السعودي الأول" },
  "55": { en: "Banque Saudi Fransi", ar: "البنك السعودي الفرنسي" },
  "60": { en: "Bank AlJazira", ar: "بنك الجزيرة" },
  "65": { en: "Saudi Investment Bank", ar: "البنك السعودي للاستثمار" },
  "80": { en: "Al Rajhi Bank", ar: "مصرف الراجحي" },
};

/** Removes spaces and dashes, upper-cases, and turns Arabic-Indic digits into 0–9. */
export const cleanIban = (input: string) => normalizeDigits(input).replace(/[\s-]/g, "").toUpperCase();

export function ibanChecksumOk(iban: string): boolean {
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let rem = 0;
  for (const ch of rearranged) {
    const v = /[A-Z]/.test(ch) ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of v) rem = (rem * 10 + Number(d)) % 97;
  }
  return rem === 1;
}

export type IbanCheck = { ok: true; iban: string; bankCode: string } | { ok: false; reason: "format" | "checksum" };

export function checkSaudiIban(input: string): IbanCheck {
  const iban = cleanIban(input);
  if (!/^SA\d{22}$/.test(iban)) return { ok: false, reason: "format" };
  if (!ibanChecksumOk(iban)) return { ok: false, reason: "checksum" };
  return { ok: true, iban, bankCode: iban.slice(4, 6) };
}
