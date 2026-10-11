import { normalizeText } from "../lib/text.js";

// Turns "2 iphone 13 128gb under 400 good condition with delivery" — or the Arabic
// "2 ايفون 13 128 جيجا اقل من 400 حالة جيدة توصيل" — into filters.
// Deterministic and explainable: the UI shows every interpretation as a removable chip.

export type ParsedQuery = {
  terms: string[];
  category?: "phone" | "laptop";
  maxPriceCents?: number;
  minPriceCents?: number;
  minCondition?: "new" | "like_new" | "good" | "fair" | "for_parts";
  quantity?: number;
  delivery?: boolean;
  pickup?: boolean;
};

// Arabic is folded first (أ/إ/آ → ا, ة → ه, ى → ي), so patterns below use folded spellings.
const PHONE_WORDS = /\b(phones?|iphones?|smartphones?|mobiles?|galaxy|pixel|android)\b|هاتف|هواتف|جوال|جوالات|موبايل|موبايلات|تلفون|تليفون|ايفون|جالكسي/i;
const LAPTOP_WORDS = /\b(laptops?|notebooks?|macbooks?|thinkpad|ultrabook|chromebook)\b|لابتوب|لاب توب|حاسوب محمول|كمبيوتر محمول|ماك ?بوك/i;

// Arabic product words → the Latin spelling sellers use in titles.
// Whole-word match for Arabic (JS  ignores Arabic letters): "ابل" must not match inside "قابل".
const ar = (word: string) => new RegExp(`(?<![ء-ي])(?:${word})(?![ء-ي])`, "g");
const TRANSLIT: [RegExp, string][] = [
  [ar("ايفون"), " iphone "],
  [ar("ماك ?بوك"), " macbook "],
  [ar("جالكسي|جالاكسي|غالاكسي"), " galaxy "],
  [ar("سامسونج|سامسونغ"), " samsung "],
  [ar("بكسل"), " pixel "],
  [ar("شاومي"), " xiaomi "],
  [ar("ريدمي"), " redmi "],
  [ar("هواوي"), " huawei "],
  [ar("لينوفو"), " lenovo "],
  [ar("ثينك ?باد"), " thinkpad "],
  [ar("ديل"), " dell "],
  [ar("اسوس"), " asus "],
  [ar("ابل"), " apple "],
  [ar("برو"), " pro "],
  [ar("ماكس"), " max "],
  [ar("اير"), " air "],
  [ar("الترا"), " ultra "],
  [ar("رام"), " ram "],
  [/(\d+)\s*(جيجابايت|غيغابايت|جيجا|جيغا|ج\.?ب)/g, " $1 gb "],
  [/(\d+)\s*(تيرابايت|تيرا)/g, " $1 tb "],
];

const STOP = new Set([
  "a", "an", "the", "for", "with", "and", "or", "in", "of", "i", "want", "need", "looking", "buy", "cheap", "used", "condition",
  "please", "me", "some", "units", "pcs", "pieces", "each", "total", "phones", "phone", "laptops", "laptop", "budget",
  // Arabic filler words (folded)
  "اريد", "ابغي", "ابي", "عايز", "محتاج", "ابحث", "عن", "في", "من", "مع", "و", "او", "حاله", "بحاله", "سعر", "رخيص", "مستعمل",
  "هاتف", "هواتف", "جوال", "جوالات", "موبايل", "تلفون", "لابتوب", "حاسوب", "كمبيوتر", "محمول", "قطعه", "قطع", "حبه", "حبات", "جهاز", "اجهزه", "قابل", "للتفاوض", "تفاوض", "ram",
]);

const money = (s: string) => Math.round(Number(s.replace(/[,$\s]/g, "")) * 100);
const CURRENCY = "(?:\\$|usd|dollars?|دولار|جنيه|ريال|درهم|دينار)?";

export function parseQuery(input: string): ParsedQuery {
  let q = ` ${normalizeText(input).toLowerCase().slice(0, 200)} `;
  const out: ParsedQuery = { terms: [] };
  if (PHONE_WORDS.test(q)) out.category = "phone";
  else if (LAPTOP_WORDS.test(q)) out.category = "laptop"; // recognised, but laptops are switched off in search for now
  const take = (re: RegExp, fn: (m: RegExpMatchArray) => void) => {
    const m = q.match(re);
    if (m) {
      fn(m);
      q = q.replace(m[0], " ");
    }
  };

  // Units first, so "128 جيجا" is never mistaken for a price or quantity.
  for (const [re, rep] of TRANSLIT.slice(-2)) q = q.replace(re, rep);

  take(/\$?\s?(\d[\d,]*(?:\.\d+)?)\s*(?:-|to|الى|حتى)\s*\$?\s?(\d[\d,]*(?:\.\d+)?)(?!\s*(gb|tb|inch|"))/, (m) => {
    out.minPriceCents = money(m[1]);
    out.maxPriceCents = money(m[2]);
  });
  take(
    new RegExp(`(?:\\b(?:under|below|max(?:imum)?|less than|up to|upto|within|budget(?: of)?)\\b|<|اقل من|تحت|بحدود|حدود|لا يزيد عن|ميزانيه|ميزانيتي|اقصي)\\s*\\$?\\s?(\\d[\\d,]*(?:\\.\\d+)?)\\s*${CURRENCY}`),
    (m) => (out.maxPriceCents = money(m[1])),
  );
  take(/\$\s?(\d[\d,]*(?:\.\d+)?)\s*(?:or less|max|and under)/, (m) => (out.maxPriceCents = money(m[1])));
  take(/(?:\b(?:over|above|min(?:imum)?|more than|at least)\b|اكثر من|فوق|علي الاقل)\s*\$?\s?(\d[\d,]*)/, (m) => (out.minPriceCents = money(m[1])));
  take(
    /\b(?:x\s?(\d{1,4})|(\d{1,4})\s?x|qty\s*(\d{1,4})|(\d{1,4})\s*(?:units?|pcs|pieces|devices|phones|laptops|of them))\b|(\d{1,4})\s*(?:قطعه|قطع|حبه|حبات|اجهزه|جهاز|هواتف|جوالات)|(?:عدد|كميه)\s*(\d{1,4})/,
    (m) => (out.quantity = Number(m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? m[6])),
  );
  take(/\b(brand new|sealed|new in box)\b|جديد بالكرتونه|جديد مختوم|مختوم|بالكرتونه/, () => (out.minCondition = "new"));
  take(/\b(like new|mint|excellent|pristine)\b|(?:مثل|زي|ك)\s?الجديد|شبه جديد|ممتاز|ممتازه|نظيف جدا/, () => (out.minCondition = "like_new"));
  take(/\b(good condition|good)\b|حاله جيده|جيد|جيده|نظيف|نظيفه/, () => (out.minCondition ??= "good"));
  take(/\b(fair|okay condition)\b|مقبول|مقبوله/, () => (out.minCondition ??= "fair"));
  take(/\b(for parts|broken|not working)\b|قطع غيار|معطل|خربان|لا يعمل/, () => (out.minCondition = "for_parts"));
  take(/\bnew\b|جديد|جديده/, () => (out.minCondition ??= "new"));
  take(/\b(deliver(?:y|ed)?|ship(?:ping|ped)?)\b|توصيل|شحن|يوصل/, () => (out.delivery = true));
  take(/\b(pick ?up|collect(?:ion)?|in person)\b|استلام|استلام شخصي|من المحل/, () => (out.pickup = true));

  // Leading quantity: "2 iphone 13" (but not "13 pro" or "128gb").
  const lead = q.trim().match(/^(\d{1,3})\s+(?=[a-z؀-ۿ])/);
  if (!out.quantity && lead && Number(lead[1]) >= 2 && Number(lead[1]) <= 500) {
    out.quantity = Number(lead[1]);
    q = q.replace(lead[1], " ");
  }

  for (const [re, rep] of TRANSLIT) q = q.replace(re, rep);

  out.terms = q
    .replace(/(\d+)\s*(gb|tb)\b/g, "$1 $2")
    .split(/[^a-z0-9ء-ي]+/)
    .filter((t) => t && !STOP.has(t) && t.length <= 30)
    .slice(0, 8);
  out.terms = out.terms.filter((t) => !["laptops", "notebook", "notebooks", "smartphone", "smartphones", "mobile", "mobiles"].includes(t));
  if (out.quantity && (out.quantity < 1 || out.quantity > 10_000)) delete out.quantity;
  return out;
}
