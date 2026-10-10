import sharp from "sharp";
import { foldArabic, normalizeDigits } from "../../lib/text.js";
import { logicalOrder } from "./ocr.js";
import type { OcrLine, OcrResult, OcrWord } from "./types.js";

// Labels naming a private identifier, in English and Arabic. On a line with such a label, every
// word that isn't part of the label is blacked out; if the label stands alone, the next line is
// (Android puts values under labels). Word membership, not position, is used because Arabic
// lines run right-to-left and OCR word order varies.
const SENSITIVE_EN =
  /\b(imei\d?|meid|esn|serial(\s*number)?|s\/n|iccid|eid|seid|udid|apple\s*id|google\s*account|account|e-?mail|phone\s*number|my\s*(phone\s*)?number|wi-?fi\s*(mac\s*)?address|bluetooth(\s*address)?|mac\s*address|ip\s*address|product\s*id|device\s*id|device\s*name|hardware\s*id|owner|name)\b/i;
// Arabic (folded: hamza forms → ا, ة → ه, ى → ي). No \b: JS word boundaries don't apply to Arabic letters.
const SENSITIVE_AR =
  /(الرقم التسلسلي|رقم تسلسلي|الرقم المسلسل|الرقم التعريفي|رقم الهويه|معرف الجهاز|معرف|اسم الجهاز|الاسم|المالك|رقم الهاتف|رقم هاتفي|رقمي|البريد الالكتروني|البريد|الحساب|عنوان wi-?fi|عنوان الواي فاي|عنوان بلوتوث|البلوتوث|عنوان ip|رقم المنتج)/i;

// Labels whose values are useful specs and safe to keep even if they look like codes.
const SAFE_EN =
  /^(model(\s*(name|number))?|processor|chip|cpu|graphics|gpu|ios\s*version|android\s*version|software\s*version|version|os\s*build|build\s*number|edition|capacity|storage|ram|memory|installed\s*ram|system\s*type|maximum\s*capacity|battery)/i;
const SAFE_AR =
  /(اسم الطراز|رقم الطراز|الطراز|الموديل|المعالج|الشريحه|اصدار|الاصدار|رقم الاصدار|السعه|سعه التخزين|التخزين|الذاكره|ذاكره الوصول العشوائي|الرام|نوع النظام|السعه القصوي|البطاريه)/;

// Generic identifier shapes: long digit runs (IMEI/ICCID), e-mail addresses, and
// serial-like tokens mixing letters and digits.
const LONG_DIGITS = /\d{8,}/;
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/;
const SERIAL_LIKE = /^(?=.*\d)(?=.*[A-Z])[A-Z0-9]{10,}$/;

const prep = (s: string) => foldArabic(normalizeDigits(s)).trim();
const isSafe = (t: string) => SAFE_EN.test(t) || SAFE_AR.test(t);

function sensitiveLabel(t: string): string | null {
  if (isSafe(t)) return null;
  return t.match(SENSITIVE_EN)?.[0] ?? t.match(SENSITIVE_AR)?.[0] ?? null;
}

/** Returns the words to black out. Errs on the side of redacting too much. */
export function findSensitiveWords(lines: OcrLine[]): OcrWord[] {
  const out = new Set<OcrWord>();
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const text = prep(line.text);
    const label = sensitiveLabel(text);
    if (label) {
      const labelWords = new Set(prep(label).toLowerCase().split(/\s+/));
      let valueWords = 0;
      for (const w of line.words) {
        const wt = prep(w.text).toLowerCase().replace(/[:：]/g, "");
        if (!wt || labelWords.has(wt)) continue;
        out.add(w);
        valueWords++;
      }
      if (valueWords === 0 && lines[i + 1]) for (const w of lines[i + 1].words) out.add(w);
    }
    const safe = isSafe(text);
    for (const w of line.words) {
      const t = prep(w.text).replace(/[^\w@.+-]/g, "");
      if (LONG_DIGITS.test(t) || EMAIL.test(t) || (!safe && SERIAL_LIKE.test(t))) out.add(w);
    }
    // IMEIs are often printed in groups ("35 209900 176148 1").
    const digits = line.words.map((w) => normalizeDigits(w.text)).join("").replace(/\D/g, "").length;
    if (!safe && digits >= 14) for (const w of line.words) if (/\d/.test(normalizeDigits(w.text))) out.add(w);
  }
  return [...out];
}

/** Draws opaque boxes over the given words and re-encodes as PNG (which also drops metadata). */
export async function redactImage(image: Buffer, words: OcrWord[]): Promise<Buffer> {
  const meta = await sharp(image).metadata();
  const W = meta.width ?? 0;
  const H = meta.height ?? 0;
  if (!words.length) return sharp(image).png().toBuffer();
  const pad = 4;
  const rects = words
    .map(({ bbox: b }) => {
      const x = Math.max(0, b.x0 - pad);
      const y = Math.max(0, b.y0 - pad);
      return `<rect x="${x}" y="${y}" width="${Math.min(W - x, b.x1 - b.x0 + pad * 2)}" height="${Math.min(H - y, b.y1 - b.y0 + pad * 2)}" fill="#000"/>`;
    })
    .join("");
  const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${rects}</svg>`);
  return sharp(image).composite([{ input: svg, top: 0, left: 0 }]).png().toBuffer();
}

/** OCR text with redacted words replaced, safe to pass to an extractor. */
export function redactOcrText(result: OcrResult, redacted: OcrWord[]): string {
  const hidden = new Set(redacted);
  return result.lines.map((l) => logicalOrder(l.words.map((w) => (hidden.has(w) ? "[redacted]" : w.text))).join(" ")).join("\n");
}

/** Final guard on any value that might be shown publicly. */
export function looksLikeIdentifier(value: string): boolean {
  const v = normalizeDigits(value);
  const compact = v.replace(/[\s-]/g, "");
  return LONG_DIGITS.test(compact) || EMAIL.test(v) || /\b(imei|serial|iccid|meid)\b/i.test(v) || /الرقم التسلسلي/.test(v);
}
