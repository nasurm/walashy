import { foldArabic, normalizeDigits } from "../../lib/text.js";
import type { Extraction, ExtractedField, Extractor, ExtractInput, FieldKey } from "./types.js";

/**
 * Rule-based extractor over OCR text, for English and Arabic About screens. Runs offline with no
 * API key. It only reports values that appear in the text next to a recognised label, so it
 * cannot invent specifications.
 */
type Parsed = string | { value: string; confidence: "medium" | "low" } | null;
type Rule = { key: FieldKey; label: RegExp; parse?: (v: string) => Parsed };

const size = (v: string) => {
  const m = v.match(/(\d+(?:\.\d+)?)\s*(GB|TB|غيغابايت|جيجابايت|جيجا|جيغا|ج\.?ب|تيرابايت|تيرا)/i);
  if (!m) return null;
  return `${m[1]} ${/^(TB|تيرا)/i.test(m[2]) ? "TB" : "GB"}`;
};
// OCR often misreads a small "GB" next to Arabic text. A bare standard storage size under a
// storage label is offered as a medium-confidence suggestion for the seller to confirm.
const STANDARD_SIZES = new Set([16, 32, 64, 128, 256, 512, 1024, 2048]);
const storageSize = (v: string): Parsed => {
  const exact = size(v);
  if (exact) return exact;
  const n = v.match(/\b(\d{2,4})\b/);
  return n && STANDARD_SIZES.has(Number(n[1])) ? { value: `${n[1]} GB`, confidence: "medium" } : null;
};
const percent = (v: string) => {
  const m = v.replace("٪", "%").match(/(\d{2,3})\s*%/);
  return m && Number(m[1]) <= 100 ? `${m[1]}%` : null;
};
const text = (v: string) => {
  const t = v.replace(/\s+/g, " ").replace(/^[\s:：.-]+|[\s|>›»<‹«:]+$/g, "").trim();
  return t.length >= 2 && t.length <= 80 ? t : null;
};

// English labels sit at the start of the line; Arabic labels can appear anywhere because OCR
// may order an RTL line either way. Arabic patterns are written in folded form (see foldArabic).
const RULES: Rule[] = [
  { key: "model", label: /^(model\s*name)\b|اسم الطراز|اسم الموديل/i, parse: text },
  { key: "model_number", label: /^(model\s*number|model\s*no\.?)\b|رقم الطراز|رقم الموديل/i, parse: text },
  { key: "model", label: /^(model|device\s*model|product\s*name)\b(?!\s*(name|number))|^الطراز|^الموديل|طراز الجهاز/i, parse: text },
  { key: "storage", label: /^(capacity|storage|internal\s*storage|total\s*storage|rom)\b|سعه التخزين|التخزين الداخلي|التخزين|^السعه(?! القصوي)/i, parse: storageSize },
  { key: "ram", label: /^(ram|installed\s*ram|memory)\b|ذاكره الوصول العشوائي|الذاكره العشوائيه|الرام|^الذاكره/i, parse: size },
  {
    key: "os_version",
    label: /^(ios\s*version|ipados\s*version|software\s*version|android\s*version|one\s*ui\s*version|macos|edition|version)\b|اصدار ios|اصدار البرنامج|اصدار اندرويد|اصدار البرامج|^الاصدار/i,
    parse: text,
  },
  { key: "processor", label: /^(processor|chip|cpu)\b|المعالج|الشريحه/i, parse: text },
  { key: "graphics", label: /^(graphics|gpu|display\s*adapter)\b|بطاقه الرسومات|الرسومات/i, parse: text },
  { key: "battery_health", label: /^(maximum\s*capacity|battery\s*health)\b|السعه القصوي|صحه البطاريه/i, parse: percent },
];

const BRANDS: [RegExp, string, "phone" | "laptop" | null][] = [
  [/\bmacbook\b|ماك ?بوك/i, "Apple", "laptop"],
  [/\biphone\b|ايفون/i, "Apple", "phone"],
  [/\bgalaxy\b|\bSM-[A-Z]\d{3}|جالكسي|سامسونج/i, "Samsung", "phone"],
  [/\bpixel\b|بكسل/i, "Google", "phone"],
  [/\bredmi\b|\bxiaomi\b|\bpoco\b|شاومي|ريدمي/i, "Xiaomi", "phone"],
  [/\boneplus\b/i, "OnePlus", "phone"],
  [/\bhuawei\b|هواوي/i, "Huawei", null],
  [/\boppo\b|اوبو/i, "Oppo", "phone"],
  [/\b(thinkpad|ideapad|lenovo)\b|لينوفو/i, "Lenovo", "laptop"],
  [/\b(xps|latitude|inspiron|dell)\b|ديل/i, "Dell", "laptop"],
  [/\b(hp|elitebook|pavilion|spectre|envy)\b/i, "HP", "laptop"],
  [/\b(asus|zenbook|vivobook|rog)\b|اسوس/i, "ASUS", "laptop"],
  [/\b(acer|aspire|swift)\b|ايسر/i, "Acer", "laptop"],
  [/\bsurface\b/i, "Microsoft", "laptop"],
];

export function extractFromText(ocrText: string, categoryHint: "phone" | "laptop", locale: "en" | "ar" = "en"): Extraction {
  const lines = normalizeDigits(ocrText).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const fields: Extraction["fields"] = {};
  const notes: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.includes("[redacted]")) continue;
    const folded = foldArabic(line);
    for (const rule of RULES) {
      const m = folded.match(rule.label);
      if (!m || fields[rule.key]) continue;
      // Remove the label wherever it sits (start of an LTR line, either end of an RTL one).
      const rest = (folded.slice(0, m.index) + " " + folded.slice((m.index ?? 0) + m[0].length)).replace(/^[\s:：.-]+/, "").trim();
      const next = lines[i + 1] ?? "";
      if (!rest && next.includes("[redacted]")) continue;
      const candidate = rest ? originalSpan(line, rest) : next;
      const parsed = rule.parse ? rule.parse(candidate) : candidate;
      if (typeof parsed === "string") fields[rule.key] = { value: parsed, confidence: rest ? "high" : "medium" };
      else if (parsed) fields[rule.key] = parsed;
      break;
    }
  }

  // Android shows the model code ("SM-G991B") under "Model"; keep it as the model number.
  if (fields.model && /^[A-Z]{1,4}-?[A-Z0-9]{4,}$/.test(fields.model.value) && !fields.model_number) {
    fields.model_number = fields.model;
    delete fields.model;
  }

  // macOS "MacBook Pro 14-inch, 2021": split screen size and year out of the model line.
  const full = lines.join("\n");
  const mac = full.match(/(MacBook\s+(?:Air|Pro))(?:\s*\(?(\d{2}(?:\.\d)?)[- ]inch,?\s*(\d{4})?\)?)?/i);
  if (mac) {
    fields.model ??= { value: mac[1], confidence: "high" };
    if (mac[2]) fields.screen_size ??= { value: `${mac[2]}"`, confidence: "high" };
    if (mac[3]) fields.year ??= { value: mac[3], confidence: "high" };
  }

  let category: Extraction["category"] = null;
  const foldedFull = foldArabic(full);
  for (const [re, brand, cat] of BRANDS) {
    const source = fields.model?.value ?? "";
    if (re.test(source) || re.test(foldedFull)) {
      const field: ExtractedField = { value: brand, confidence: re.test(source) ? "high" : "medium" };
      fields.brand ??= field;
      category ??= cat;
      break;
    }
  }
  if (!category) {
    if (/android|ios\s*version|imei|اندرويد|اصدار ios/i.test(foldedFull)) category = "phone";
    else if (/processor|installed ram|windows|system type|macos|المعالج|ويندوز|نوع النظام/i.test(foldedFull)) category = "laptop";
  }
  const ar = locale === "ar";
  const catName = (c: string) => (ar ? (c === "phone" ? "هاتف" : "لابتوب") : c);
  if (category && category !== categoryHint)
    notes.push(ar ? `يبدو أن هذا ${catName(category)}، لكنك اخترت ${catName(categoryHint)}. تحقق من الفئة.` : `This looks like a ${category}, but you chose ${categoryHint}. Check the category.`);
  if (!Object.keys(fields).length) notes.push(ar ? "تعذّرت قراءة أي مواصفات من هذه الصورة." : "No specifications could be read from this image.");
  return { category, fields, notes };
}

/** Maps a folded substring back to the original text when possible, so values keep their spelling. */
function originalSpan(original: string, foldedPart: string): string {
  const idx = foldArabic(original).indexOf(foldedPart);
  return idx >= 0 && foldArabic(original).length === original.length ? original.slice(idx, idx + foldedPart.length) : foldedPart;
}

export class LocalExtractor implements Extractor {
  readonly name = "local";
  async extract(input: ExtractInput) {
    return { extraction: extractFromText(input.ocrText, input.categoryHint, input.locale) };
  }
}
