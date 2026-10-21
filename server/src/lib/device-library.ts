// The device library (device-library/ at the repo root): what each phone really is, kept as data staff can edit.
//   devices.json: brand → model → storage options, the colours the maker sells it in, and the current new price in SAR.
//   images/<Brand>/<Model>/: real product photos, one per colour (see device-library/README.md).
// The app reads it for the sell form (pick a colour the model actually comes in), for "price new", and for photos.

import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { config } from "../config.js";
import { invalidateCatalog } from "./cache.js";
import { SYSTEM, many, tx } from "./db.js";
import { log } from "./logger.js";

const color = z.object({ en: z.string().min(1).max(60), ar: z.string().min(1).max(60), hex: z.string().regex(/^#[0-9a-f]{6}$/i) });
const model = z.object({
  storage: z.array(z.number().int().positive()).default([]),
  // Storage in GB → price in SAR. Only prices someone checked; a model no longer sold new has none.
  prices: z.record(z.string(), z.number().positive()).default({}),
  source: z.string().optional(),
  colors: z.array(color).default([]),
});
const file = z.object({
  asOf: z.string().optional(),
  phone: z.record(z.string(), z.record(z.string(), model)).default({}),
  laptop: z.record(z.string(), z.record(z.string(), model)).default({}),
});

export type DeviceColor = z.infer<typeof color>;
export type DeviceModel = z.infer<typeof model> & { brand: string; name: string };
type Library = { asOf: string | null; models: Map<string, DeviceModel> };

const IMAGE_EXT = /\.(jpe?g|png|webp|avif)$/i;
/** Case, spaces and punctuation don't matter when matching names: "natural-titanium.JPG" is "Natural Titanium". */
export const norm = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
const key = (category: string, brand: string, name: string) => `${category}\n${norm(brand)}\n${norm(name)}`;

const libraryDir = () => path.resolve(config.DEVICE_LIBRARY_DIR);

let loaded: { at: number; lib: Library } | null = null;

/** Reads devices.json, at most once a minute, so edits show up without a restart. A broken file is logged, not fatal. */
export function library(): Library {
  if (loaded && Date.now() - loaded.at < 60_000) return loaded.lib;
  const lib: Library = { asOf: null, models: new Map() };
  try {
    const raw = file.parse(JSON.parse(readFileSync(path.join(libraryDir(), "devices.json"), "utf8")));
    lib.asOf = raw.asOf ?? null;
    for (const category of ["phone", "laptop"] as const)
      for (const [brand, models] of Object.entries(raw[category]))
        for (const [name, m] of Object.entries(models)) lib.models.set(key(category, brand, name), { ...m, brand, name });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") log.warn({ err }, "device library: devices.json could not be read");
  }
  loaded = { at: Date.now(), lib };
  return lib;
}

export const findDevice = (category: string, brand: string, name: string) => library().models.get(key(category, brand, name)) ?? null;

export function devicesFor(category: string) {
  return [...library().models.entries()].filter(([k]) => k.startsWith(`${category}\n`)).map(([, m]) => m);
}

/** The maker's name for a colour the seller typed or picked, in English or Arabic; null if the model doesn't come in it. */
export function matchColor(device: DeviceModel, value: string): DeviceColor | null {
  const v = norm(value);
  return device.colors.find((c) => norm(c.en) === v || norm(c.ar) === v) ?? null;
}

/** Arabic name and swatch for a colour name, from any model that comes in it (for filters across models). */
export function colorInfo(name: string): { ar: string | null; hex: string | null } {
  const n = norm(name);
  for (const d of library().models.values()) {
    const c = d.colors.find((x) => norm(x.en) === n || norm(x.ar) === n);
    if (c) return { ar: c.ar, hex: c.hex };
  }
  return { ar: null, hex: null };
}

/** Current new price in halalas, or null when nobody has recorded one for this storage. */
export function libraryPriceCents(category: string, brand: string, name: string, storageGb: number | null): number | null {
  const d = findDevice(category, brand, name);
  const sar = d && storageGb ? d.prices[String(storageGb)] : undefined;
  return sar ? Math.round(sar * 100) : null;
}

/**
 * Brings products' new prices in line with the library: its price where it has one, none where the model is listed but
 * that storage isn't priced (no longer sold new). Products the library doesn't know, and prices staff set, are left alone.
 */
export async function syncLibraryPrices() {
  const changed = await tx(SYSTEM, async (db) => {
    const rows = await many(db, "SELECT id, category, brand, model, storage_gb, new_price_cents FROM products WHERE NOT new_price_by_staff");
    let n = 0;
    for (const r of rows) {
      if (!findDevice(r.category, r.brand, r.model)) continue;
      const cents = libraryPriceCents(r.category, r.brand, r.model, r.storage_gb);
      if (cents === r.new_price_cents) continue;
      await db.query("UPDATE products SET new_price_cents = $2 WHERE id = $1", [r.id, cents]);
      n++;
    }
    return n;
  });
  if (changed) invalidateCatalog();
  return changed;
}

// ---------------------------------------------------------------------------
// Real photos: images/<Brand>/<Model>/<Colour>.jpg, or a <Colour>/ folder of several angles, plus default.jpg.
// ---------------------------------------------------------------------------

const listDir = (dir: string) => {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
};
const isDir = (p: string) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

/** Finds a child folder by name, ignoring case and punctuation. */
const child = (dir: string, name: string) => {
  const hit = listDir(dir).find((f) => norm(f) === norm(name) && isDir(path.join(dir, f)));
  return hit ? path.join(dir, hit) : null;
};

/**
 * Photos for a model in a colour, in display order. Falls back to the model's default photo(s) when there is none for
 * that colour, and to nothing (the caller decides) when the model has no folder or the folder is empty.
 */
export function deviceImages(category: string, brand: string, name: string, colorName?: string | null, opts: { exact?: boolean } = {}): string[] {
  const root = path.join(libraryDir(), "images");
  // Laptops sit under images/laptops/<Brand>/…; phones directly under images/<Brand>/….
  const base = category === "phone" ? root : child(root, `${category}s`);
  const brandDir = base && child(base, brand);
  const modelDir = brandDir && child(brandDir, name);
  if (!modelDir) return [];
  const files = listDir(modelDir).filter((f) => IMAGE_EXT.test(f));
  const stem = (f: string) => norm(f.replace(IMAGE_EXT, ""));
  const pick = (wanted: string[]) => {
    for (const w of wanted.filter(Boolean)) {
      const file = files.find((f) => stem(f) === norm(w));
      if (file) return [path.join(modelDir, file)];
      const folder = child(modelDir, w);
      if (folder) {
        const shots = listDir(folder).filter((f) => IMAGE_EXT.test(f)).sort(byView);
        if (shots.length) return shots.map((f) => path.join(folder, f));
      }
    }
    return [];
  };
  const d = findDevice(category, brand, name);
  const c = colorName && d ? matchColor(d, colorName) : null;
  const forColor = colorName ? pick(c ? [c.en, c.ar] : [colorName]) : [];
  if (forColor.length || opts.exact) return forColor;
  const fallback = pick(["default"]);
  if (fallback.length) return fallback;
  // A folder with a single photo in it is the model's photo, unless it's named after a colour: a photo of one colour
  // never stands in for another.
  const named = (f: string) => d?.colors.some((x) => norm(x.en) === stem(f) || norm(x.ar) === stem(f));
  return files.length === 1 && !named(files[0]) ? [path.join(modelDir, files[0])] : [];
}

/** Angles named after the guided photo steps come in that order (front first, it's the cover); the rest by name. */
const VIEW_ORDER = ["front", "back", "left", "right", "screenon", "screen"];
function byView(a: string, b: string) {
  const rank = (f: string) => {
    const i = VIEW_ORDER.indexOf(norm(f.replace(IMAGE_EXT, "")));
    return i < 0 ? VIEW_ORDER.length : i;
  };
  return rank(a) - rank(b) || a.localeCompare(b, "en", { numeric: true });
}

/** The photo-step view a library photo stands in for, read from its file name ("back.jpg" → back). */
export function viewOfImage(file: string): string | null {
  const s = norm(path.basename(file).replace(IMAGE_EXT, ""));
  if (s === "screenon" || s === "screen") return "screen_on";
  return ["front", "back", "left", "right"].includes(s) ? s : null;
}
