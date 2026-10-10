import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { config } from "../../config.js";
import { hmac, safeEqual } from "../../lib/crypto.js";

export interface StorageProvider {
  put(key: string, data: Buffer): Promise<void>;
  get(key: string): Promise<Buffer | null>;
  /** Deletes a file, or a media folder with all its variants. */
  delete(key: string): Promise<void>;
}

/**
 * Private local disk. Nothing here is web-served directly: every read goes through the API,
 * which checks access (public listing photo, or an HMAC-signed, expiring URL).
 * Swap for an S3-compatible implementation when moving off a single host.
 */
class LocalDiskStorage implements StorageProvider {
  private root = path.resolve(config.MEDIA_DIR);
  private resolve(key: string) {
    if (!/^[a-z0-9/_.-]+$/i.test(key) || key.includes("..")) throw new Error("invalid storage key");
    return path.join(this.root, key);
  }
  async put(key: string, data: Buffer) {
    const p = this.resolve(key);
    await mkdir(path.dirname(p), { recursive: true });
    await writeFile(p, data);
  }
  async get(key: string) {
    try {
      return await readFile(this.resolve(key));
    } catch {
      return null;
    }
  }
  async delete(key: string) {
    await rm(this.resolve(key), { force: true, recursive: true });
  }
}

export const storage: StorageProvider = new LocalDiskStorage();

// --- Signed URLs for private media ---
export function signMediaUrl(mediaId: string, variant: "full" | "thumb", ttlSec = 600): string {
  const exp = Math.floor(Date.now() / 1000) + ttlSec;
  const sig = hmac(config.MEDIA_SIGNING_KEY, `${mediaId}:${variant}:${exp}`).slice(0, 32);
  return `/media/${mediaId}/${variant}?exp=${exp}&sig=${sig}`;
}

export function verifyMediaSignature(mediaId: string, variant: string, exp: string, sig: string): boolean {
  const e = Number(exp);
  if (!Number.isFinite(e) || e < Date.now() / 1000) return false;
  return safeEqual(hmac(config.MEDIA_SIGNING_KEY, `${mediaId}:${variant}:${e}`).slice(0, 32), sig ?? "");
}

export const publicMediaUrl = (mediaId: string, variant: "full" | "thumb") => `/media/public/${mediaId}/${variant}`;
