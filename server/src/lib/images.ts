import sharp, { type Metadata } from "sharp";
import { badRequest } from "./errors.js";

// Uploads are untrusted. Only these containers are accepted, checked by magic bytes and then
// fully decoded and re-encoded, which discards metadata (EXIF/GPS) and anything appended.
function sniff(buf: Buffer): "jpeg" | "png" | "webp" | "heic" | null {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpeg";
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return "webp";
  if (buf.toString("ascii", 4, 8) === "ftyp" && /heic|heix|mif1|msf1/.test(buf.toString("ascii", 8, 12))) return "heic";
  return null;
}

const MAX_PIXELS = 40_000_000; // decompression-bomb guard
export const BLUR_THRESHOLD = 40;

export type ProcessedImage = {
  full: Buffer;
  thumb: Buffer;
  width: number;
  height: number;
  blurScore: number;
  isBlurry: boolean;
};

function open(buf: Buffer) {
  const kind = sniff(buf);
  if (kind === "heic") throw badRequest("HEIC photos aren't supported yet. Choose JPEG or PNG (on iPhone: Settings → Camera → Formats → Most Compatible).");
  if (!kind) throw badRequest("This file isn't a supported image. Upload a JPEG, PNG or WebP photo.");
  return sharp(buf, { limitInputPixels: MAX_PIXELS, failOn: "error" });
}

/** Variance of the Laplacian on a downscaled greyscale copy; low values mean a blurry photo. */
export async function blurScore(img: Buffer): Promise<number> {
  const stats = await sharp(img)
    .greyscale()
    .resize({ width: 640, height: 640, fit: "inside", withoutEnlargement: true })
    .convolve({ width: 3, height: 3, kernel: [0, 1, 0, 1, -4, 1, 0, 1, 0], offset: 128 })
    .stats();
  const sd = stats.channels[0].stdev;
  return Math.round(sd * sd * 10) / 10;
}

export async function processPhoto(buf: Buffer): Promise<ProcessedImage> {
  let base: Buffer;
  let meta: Metadata;
  try {
    base = await open(buf).rotate().toBuffer();
    meta = await sharp(base).metadata();
  } catch (err) {
    if ((err as { status?: number }).status) throw err;
    throw badRequest("This image couldn't be read. It may be damaged; try taking the photo again.");
  }
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  if (width < 300 || height < 300) throw badRequest("This photo is too small. Use a photo at least 300 pixels on each side.");
  const [full, thumb, score] = await Promise.all([
    sharp(base).resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true }).webp({ quality: 80 }).toBuffer(),
    sharp(base).resize({ width: 480, height: 480, fit: "inside", withoutEnlargement: true }).webp({ quality: 72 }).toBuffer(),
    blurScore(base),
  ]);
  const fm = await sharp(full).metadata();
  return { full, thumb, width: fm.width ?? width, height: fm.height ?? height, blurScore: score, isBlurry: score < BLUR_THRESHOLD };
}

/** About-screen images: keep enough resolution for OCR, strip metadata, normalise to PNG. */
/** A home page banner: a wide version for large screens and a smaller one for phones, both WebP. */
export async function processBanner(buf: Buffer): Promise<{ wide: Buffer; small: Buffer }> {
  const base = await open(buf).rotate().toBuffer();
  const meta = await sharp(base).metadata();
  if ((meta.width ?? 0) < 800) throw badRequest("This picture is too narrow for a banner. Use one at least 800 pixels wide (1600×500 is ideal).");
  const [wide, small] = await Promise.all([
    sharp(base).resize({ width: 1920, height: 960, fit: "inside", withoutEnlargement: true }).webp({ quality: 82 }).toBuffer(),
    sharp(base).resize({ width: 900, height: 900, fit: "inside", withoutEnlargement: true }).webp({ quality: 78 }).toBuffer(),
  ]);
  return { wide, small };
}

export async function normaliseForOcr(buf: Buffer): Promise<Buffer> {
  try {
    return await open(buf).rotate().resize({ width: 2400, height: 2400, fit: "inside", withoutEnlargement: true }).png().toBuffer();
  } catch (err) {
    if ((err as { status?: number }).status) throw err;
    throw badRequest("This image couldn't be read. Try another screenshot.");
  }
}
