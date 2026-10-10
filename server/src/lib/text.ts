// Text normalisation shared by search, redaction and validation, so Arabic and English input
// behave the same. Arabic-Indic (٠-٩) and Extended Arabic-Indic/Persian (۰-۹) digits become ASCII.

export function normalizeDigits(s: string): string {
  return s
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/٫/g, ".") // Arabic decimal separator
    .replace(/٬/g, ","); // Arabic thousands separator
}

/** Folds common Arabic spelling variants (hamza forms, taa marbuta, alif maqsura, tatweel, diacritics). */
export function foldArabic(s: string): string {
  return s
    .replace(/[ً-ٰٟ]/g, "") // harakat
    .replace(/ـ/g, "") // tatweel
    .replace(/[إأآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/ؤ/g, "و")
    .replace(/ئ/g, "ي");
}

export const normalizeText = (s: string) => foldArabic(normalizeDigits(s));

export type Locale = "en" | "ar";
export const LOCALES: Locale[] = ["en", "ar"];

/** Picks a supported locale from an Accept-Language header or explicit value. */
export function pickLocale(value: string | undefined | null): Locale {
  if (!value) return "en";
  for (const part of value.toLowerCase().split(",")) {
    const tag = part.trim().split(";")[0];
    if (tag.startsWith("ar")) return "ar";
    if (tag.startsWith("en")) return "en";
  }
  return "en";
}
