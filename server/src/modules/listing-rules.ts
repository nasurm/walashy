import { FIELD_LABELS } from "../adapters/ai/types.js";
import { publicMediaUrl, signMediaUrl } from "../adapters/storage/index.js";

/** Every category the app knows how to list. Which are open is up to staff (catalog_categories.visible). */
export type Category = "phone" | "laptop";
export type SpecEntry = { value: string; source: "ai" | "seller"; confidence?: "high" | "medium" | "low"; confirmed: boolean; note?: string };
export type Specs = Record<string, SpecEntry>;

export const CONDITIONS = ["new", "like_new", "good", "fair", "for_parts"] as const;
export const CONDITION_LABELS: Record<string, string> = {
  new: "New, sealed",
  like_new: "Like new",
  good: "Good",
  fair: "Fair",
  for_parts: "For parts",
};

export const REQUIRED_SPECS: Record<Category, string[]> = {
  phone: ["brand", "model", "storage"],
  laptop: ["brand", "model", "processor", "ram", "storage"],
};

export const OPTIONAL_SPECS: Record<Category, string[]> = {
  phone: ["model_number", "ram", "os_version", "battery_health", "color"],
  laptop: ["graphics", "os_version", "screen_size", "year"],
};

/**
 * Guided photo steps, in the order the seller is asked for them. Only the first two are required, so a phone
 * can go live in a couple of minutes; the rest are suggested (and the listing tips nudge for them later).
 */
export const PHOTO_VIEWS: Record<Category, { view: string; label: string; hint: string }[]> = {
  phone: [
    { view: "front", label: "Front", hint: "Screen facing the camera, phone switched off, on a plain surface." },
    { view: "back", label: "Back", hint: "Whole back in frame, including the camera bump." },
    { view: "left", label: "Left side", hint: "Hold it edge-on so the buttons are visible." },
    { view: "right", label: "Right side", hint: "The other edge, buttons and SIM tray visible." },
    { view: "screen_on", label: "Screen on", hint: "Switched on, showing the home screen at full brightness." },
  ],
  laptop: [
    { view: "lid", label: "Lid closed", hint: "Top of the lid, whole laptop in frame." },
    { view: "screen_on", label: "Screen on", hint: "Open and switched on, showing the desktop." },
    { view: "keyboard", label: "Keyboard", hint: "Straight down onto the keyboard and trackpad." },
    { view: "ports_left", label: "Left ports", hint: "Left edge, so every port is visible." },
    { view: "ports_right", label: "Right ports", hint: "Right edge, so every port is visible." },
    { view: "bottom", label: "Underside", hint: "Flip it over; include feet and any labels (we hide serial numbers)." },
  ],
};

export const REQUIRED_VIEW_COUNT = 2;

export const DAMAGE_VIEW = { view: "damage", label: "Damage", hint: "Close-up of each scratch, crack or dent you mentioned." };

export function needsDamagePhoto(condition: string | null, defects: string): boolean {
  return condition === "fair" || condition === "for_parts" || defects.trim().length > 0;
}

type MediaRow = { id: string; kind: string; view: string | null; is_blurry: boolean; is_public: boolean; position: number; width: number; height: number; blur_score: number };

export function missingViews(category: Category, media: MediaRow[], condition: string | null, defects: string) {
  const have = new Set(media.filter((m) => m.kind === "photo" && !m.is_blurry).map((m) => m.view));
  const required = PHOTO_VIEWS[category].slice(0, REQUIRED_VIEW_COUNT);
  if (needsDamagePhoto(condition, defects)) required.push(DAMAGE_VIEW);
  return required.filter((v) => !have.has(v.view));
}

/** Short follow-up questions for missing or uncertain specs. Never fills anything in itself. */
export function specQuestions(category: Category, specs: Specs) {
  const qs: { field: string; question: string; reason: "missing" | "uncertain" }[] = [];
  for (const key of REQUIRED_SPECS[category]) {
    const s = specs[key];
    if (!s?.value) qs.push({ field: key, question: `What is the ${FIELD_LABELS[key]?.toLowerCase() ?? key}?`, reason: "missing" });
    else if (s.source === "ai" && !s.confirmed && s.confidence !== "high")
      qs.push({ field: key, question: `Is the ${FIELD_LABELS[key]?.toLowerCase() ?? key} "${s.value}"?`, reason: "uncertain" });
  }
  for (const [key, s] of Object.entries(specs)) {
    if (REQUIRED_SPECS[category].includes(key)) continue;
    if (s.source === "ai" && !s.confirmed && s.confidence === "low")
      qs.push({ field: key, question: `Is the ${FIELD_LABELS[key]?.toLowerCase() ?? key} "${s.value}"?`, reason: "uncertain" });
  }
  return qs;
}

export function buildTitle(category: Category, specs: Specs): string {
  const v = (k: string) => specs[k]?.value?.trim() ?? "";
  const brand = v("brand");
  const model = v("model");
  const name = model.toLowerCase().startsWith(brand.toLowerCase()) ? model : `${brand} ${model}`.trim();
  const extra = category === "phone" ? [v("storage")] : [v("processor").replace(/\(R\)|\(TM\)/g, ""), v("ram") && `${v("ram")} RAM`, v("storage")];
  return [name, ...extra.filter(Boolean)].join(", ").slice(0, 120);
}

export function storageGb(value: string | undefined): number | null {
  const m = value?.match(/(\d+(?:\.\d+)?)\s*(GB|TB)/i);
  if (!m) return null;
  return Math.round(Number(m[1]) * (m[2].toUpperCase() === "TB" ? 1024 : 1));
}

export function productSlug(category: string, brand: string, model: string, storage: number | null) {
  const n = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return [category, n(brand), n(model), storage ? `${storage}gb` : "any"].join(":");
}

export function mediaView(m: MediaRow & { listing_status?: string }, signed: boolean) {
  const url = (variant: "full" | "thumb") => (m.is_public && !signed ? publicMediaUrl(m.id, variant) : signMediaUrl(m.id, variant));
  return { id: m.id, kind: m.kind, view: m.view, isBlurry: m.is_blurry, blurScore: m.blur_score, width: m.width, height: m.height, url: url("full"), thumbUrl: url("thumb") };
}

/** Public specs: values only, plus whether they were read from the About screen. */
export function publicSpecs(specs: Specs) {
  return Object.entries(specs)
    .filter(([, s]) => s.value)
    .map(([key, s]) => ({ key, label: FIELD_LABELS[key] ?? key, value: s.value, fromAboutScreen: s.source === "ai" }));
}
