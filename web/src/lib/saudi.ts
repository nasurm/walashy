// Saudi-specific lists and checks used by the profile and checkout. Kept in sync with
// server/src/lib/cities.ts and server/src/lib/iban.ts; the server checks everything again.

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

/** City name in the reader's language. Older free-text values (either language) are matched too. */
export function cityName(value: string | null | undefined, locale: "en" | "ar"): string {
  if (!value) return "";
  const c = SA_CITIES.find((x) => x.en === value || x.ar === value);
  return c ? c[locale] : value;
}

/** The list sorted for the reader's language. */
export const citiesFor = (locale: "en" | "ar") => [...SA_CITIES].sort((a, b) => a[locale].localeCompare(b[locale], locale));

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

/** Arabic-Indic and Persian digits → 0–9, so "٠٥" and "05" are the same. */
export const westernDigits = (s: string) =>
  s.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));

/** Keeps only digits (after converting Arabic-Indic ones), up to `max`. */
export const onlyDigits = (s: string, max: number) => westernDigits(s).replace(/\D/g, "").slice(0, max);

/** "sa03 8000…" → "SA03 8000 0000 6080 1016 7519", the way banks print it. Accepts a pasted IBAN with or without spaces. */
export function formatIban(input: string): string {
  let v = westernDigits(input).toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (/^\d/.test(v)) v = "SA" + v; // typed the digits only
  return v.slice(0, 24).replace(/(.{4})(?=.)/g, "$1 ");
}

export type IbanState = { state: "empty" | "typing" | "bad_format" | "bad_checksum" | "ok"; bank?: { en: string; ar: string } };

export function checkIban(input: string): IbanState {
  const v = input.replace(/\s/g, "");
  if (!v) return { state: "empty" };
  if (!v.startsWith("SA") || /[^0-9]/.test(v.slice(2))) return { state: "bad_format" };
  const bank = v.length >= 6 ? SA_BANKS[v.slice(4, 6)] : undefined;
  if (v.length < 24) return { state: "typing", bank };
  const r = v.slice(4) + v.slice(0, 4);
  let rem = 0;
  for (const ch of r) {
    const n = /[A-Z]/.test(ch) ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of n) rem = (rem * 10 + Number(d)) % 97;
  }
  return rem === 1 ? { state: "ok", bank } : { state: "bad_checksum", bank };
}

export type Address = {
  recipient: string;
  city: string;
  district: string;
  street: string;
  buildingNo: string;
  postalCode: string;
  additionalNo: string | null;
  shortCode: string | null;
  notes: string | null;
};

/** One readable block, the way a Saudi courier expects it (also what checkout sends to the seller). */
export function formatAddress(a: Address, locale: "en" | "ar"): string {
  const ar = locale === "ar";
  const line1 = ar ? `${a.buildingNo} ${a.street}، حي ${a.district}` : `${a.buildingNo} ${a.street}, ${a.district}`;
  const line2 = `${cityName(a.city, locale)} ${a.postalCode}${a.additionalNo ? `-${a.additionalNo}` : ""}`;
  return [a.recipient, line1, line2, a.shortCode ? (ar ? `العنوان المختصر: ${a.shortCode}` : `Short address: ${a.shortCode}`) : null, a.notes]
    .filter(Boolean)
    .join("\n");
}
