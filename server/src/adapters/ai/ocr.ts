import { copyFile, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { createWorker, type Worker } from "tesseract.js";
import { normalizeDigits } from "../../lib/text.js";
import type { OcrLine, OcrResult } from "./types.js";

// English and Arabic language data ship in node_modules (@tesseract.js-data/eng, /ara), so OCR
// runs fully offline. Tesseract wants both files in one folder, so they are copied together once.
const require = createRequire(import.meta.url);
const LANGS = ["eng", "ara"] as const;
const LANG_DIR = path.resolve(".tesseract-cache", "lang");

let workerPromise: Promise<Worker> | null = null;

async function prepareLangDir() {
  await mkdir(LANG_DIR, { recursive: true });
  for (const code of LANGS) {
    const pkg = require(`@tesseract.js-data/${code}`) as { langPath: string };
    await copyFile(path.join(pkg.langPath, `${code}.traineddata.gz`), path.join(LANG_DIR, `${code}.traineddata.gz`));
  }
}

function getWorker(): Promise<Worker> {
  workerPromise ??= prepareLangDir().then(() =>
    createWorker([...LANGS], 1, { langPath: LANG_DIR, gzip: true, cachePath: path.resolve(".tesseract-cache") }),
  );
  return workerPromise;
}

export async function ocr(image: Buffer, timeoutMs = 90_000): Promise<OcrResult> {
  const worker = await getWorker();
  const run = worker.recognize(image, {}, { blocks: true, text: true });
  const timeout = new Promise<never>((_, rej) => setTimeout(() => rej(new Error("OCR timed out")), timeoutMs).unref());
  const { data } = await Promise.race([run, timeout]);
  const lines: OcrLine[] = [];
  for (const block of data.blocks ?? []) {
    for (const para of block.paragraphs) {
      for (const line of para.lines) {
        const words = line.words
          .map((w) => ({ text: clean(w.text), bbox: w.bbox, confidence: w.confidence }))
          .filter((w) => w.text);
        lines.push({ text: logicalOrder(words.map((w) => w.text)).join(" "), words });
      }
    }
  }
  return { text: lines.map((l) => l.text).join("\n"), lines, confidence: data.confidence };
}

const BIDI_MARKS = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const ARABIC = /[\u0600-\u06ff]/;
const clean = (s: string) => normalizeDigits(s.replace(BIDI_MARKS, "")).trim();

/**
 * Tesseract returns an Arabic line's words right-to-left, so an embedded Latin run such as
 * "iPhone 13" comes out as "13 iPhone". Reverse each non-Arabic run on lines containing Arabic.
 */
export function logicalOrder(words: string[]): string[] {
  if (!words.some((w) => ARABIC.test(w))) return words;
  const out: string[] = [];
  let run: string[] = [];
  for (const w of words) {
    if (ARABIC.test(w)) {
      out.push(...run.reverse(), w);
      run = [];
    } else run.push(w);
  }
  return [...out, ...run.reverse()];
}

export async function shutdownOcr() {
  if (workerPromise) {
    const w = await workerPromise;
    workerPromise = null;
    await w.terminate();
  }
}
