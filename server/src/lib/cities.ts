import { normalizeDigits } from "./text.js";

// Saudi cities a profile or address can choose from. Stored by English name; shown in the reader's
// language. Choosing from a list (instead of typing) keeps "Riyadh", "riyad" and "الرياض" one city.
// Keep in sync with web/src/lib/saudi.ts.
export const SA_CITIES: { en: string; ar: string }[] = [
  { en: "Riyadh", ar: "الرياض" },
  { en: "Jeddah", ar: "جدة" },
  { en: "Makkah", ar: "مكة المكرمة" },
  { en: "Madinah", ar: "المدينة المنورة" },
  { en: "Dammam", ar: "الدمام" },
  { en: "Khobar", ar: "الخبر" },
  { en: "Dhahran", ar: "الظهران" },
  { en: "Jubail", ar: "الجبيل" },
  { en: "Al Ahsa", ar: "الأحساء" },
  { en: "Qatif", ar: "القطيف" },
  { en: "Hafr Al Batin", ar: "حفر الباطن" },
  { en: "Taif", ar: "الطائف" },
  { en: "Buraydah", ar: "بريدة" },
  { en: "Unaizah", ar: "عنيزة" },
  { en: "Hail", ar: "حائل" },
  { en: "Tabuk", ar: "تبوك" },
  { en: "Abha", ar: "أبها" },
  { en: "Khamis Mushait", ar: "خميس مشيط" },
  { en: "Najran", ar: "نجران" },
  { en: "Jazan", ar: "جازان" },
  { en: "Al Baha", ar: "الباحة" },
  { en: "Arar", ar: "عرعر" },
  { en: "Sakaka", ar: "سكاكا" },
  { en: "Yanbu", ar: "ينبع" },
  { en: "Al Kharj", ar: "الخرج" },
  { en: "Al Majmaah", ar: "المجمعة" },
  { en: "Al Qurayyat", ar: "القريات" },
  { en: "Bisha", ar: "بيشة" },
];

const fold = (s: string) =>
  normalizeDigits(s)
    .trim()
    .toLowerCase()
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/^(ال|al[\s-]?)/, "")
    .replace(/[\s-]+/g, " ");

/** The canonical (English) city name for an English or Arabic spelling, or null if it isn't on the list. */
export function canonicalCity(input: string): string | null {
  const f = fold(input);
  if (!f) return null;
  return SA_CITIES.find((c) => fold(c.en) === f || fold(c.ar) === f)?.en ?? null;
}
