import { getExtractor, localExtractor, type Extraction, type Usage } from "../adapters/ai/index.js";
import { ocr } from "../adapters/ai/ocr.js";
import { findSensitiveWords, looksLikeIdentifier, redactImage, redactOcrText } from "../adapters/ai/redaction.js";
import { storage } from "../adapters/storage/index.js";
import { config } from "../config.js";
import { SYSTEM, one, tx } from "../lib/db.js";
import { NOTIFY, notify } from "../lib/i18n.js";
import { log } from "../lib/logger.js";
import { getSetting } from "../lib/settings.js";
import type { Specs } from "./listing-rules.js";

const MSG = {
  unreadable: {
    en: "We couldn't read this image. Try a sharper screenshot, or enter the details yourself.",
    ar: "تعذّرت قراءة هذه الصورة. جرّب لقطة شاشة أوضح، أو أدخل التفاصيل بنفسك.",
  },
  failed: {
    en: "Reading the screenshot failed. Enter the details yourself; your draft is saved.",
    ar: "فشلت قراءة لقطة الشاشة. أدخل التفاصيل بنفسك؛ مسودتك محفوظة.",
  },
  budget: {
    en: "The AI reader is paused for today, so the basic reader was used. Check every field.",
    ar: "القارئ الذكي متوقف لهذا اليوم، لذلك استُخدم القارئ الأساسي. تحقّق من كل حقل.",
  },
  fallback: {
    en: "The AI reader didn't respond, so the basic reader was used. Check every field.",
    ar: "لم يستجب القارئ الذكي، لذلك استُخدم القارئ الأساسي. تحقّق من كل حقل.",
  },
};

/**
 * About-screen pipeline: OCR → find identifiers → black them out → delete the original →
 * extract specs from the redacted image/text → merge into the draft as unconfirmed suggestions.
 * Fails closed: if OCR can't run, nothing is sent to an AI provider and the original is deleted.
 * The AI never publishes, prices or confirms anything; the seller does.
 */
export async function runExtraction(extractionId: string): Promise<void> {
  const ctx: { media_id: string; listing_id: string; seller_id: string; provider: "local" | "claude" | "off"; key: string; category: "phone" | "laptop"; locale: "en" | "ar" } | null = await tx(SYSTEM, async (db) => {
    const ex = await one(
      db,
      `UPDATE ai_extractions SET status = 'processing' WHERE id = $1 AND status IN ('queued', 'processing')
       RETURNING id, listing_id, seller_id, media_id, provider`,
      [extractionId],
    );
    if (!ex) return null;
    const m = await one(db, "SELECT storage_key FROM media WHERE id = $1", [ex.media_id]);
    const l = await one(db, "SELECT category FROM listings WHERE id = $1", [ex.listing_id]);
    const u = await one(db, "SELECT locale FROM users WHERE id = $1", [ex.seller_id]);
    return { ...ex, key: m?.storage_key as string, category: l.category as "phone" | "laptop", locale: (u?.locale === "ar" ? "ar" : "en") as "en" | "ar" };
  });
  if (!ctx) return;

  const fail = async (msg: { en: string; ar: string }, detail?: string) => {
    if (ctx.key) await storage.delete(`${ctx.key}/original.png`);
    if (detail) log.warn({ extractionId, detail }, "AI extraction failed");
    await tx(SYSTEM, (db) =>
      db.query("UPDATE ai_extractions SET status = 'failed', error = $2, finished_at = now() WHERE id = $1", [extractionId, msg[ctx.locale]]),
    );
  };

  const original = ctx.key ? await storage.get(`${ctx.key}/original.png`) : null;
  if (!original) return fail(MSG.failed, "original missing");

  // 1. OCR and redaction (local, offline).
  let redacted: Buffer;
  let ocrText: string;
  let redactions: number;
  try {
    const result = await ocr(original);
    if (!result.lines.length || result.confidence < 20) return fail(MSG.unreadable, `low OCR confidence ${result.confidence}`);
    const sensitive = findSensitiveWords(result.lines);
    redacted = await redactImage(original, sensitive);
    ocrText = redactOcrText(result, sensitive);
    redactions = sensitive.length;
  } catch (err) {
    return fail(MSG.unreadable, (err as Error).message);
  }
  await storage.put(`${ctx.key}/redacted.png`, redacted);
  await storage.delete(`${ctx.key}/original.png`);
  await tx(SYSTEM, (db) => db.query("UPDATE media SET redacted = true, bytes = $2 WHERE id = $1", [ctx.media_id, redacted.length]));

  // 2. Extraction, within budget, with a local fallback so the seller is never stuck.
  const notes: string[] = [];
  let extractor = getExtractor(ctx.provider) ?? localExtractor;
  if (extractor.name === "claude" && !(await withinBudget())) {
    extractor = localExtractor;
    notes.push(MSG.budget[ctx.locale]);
  }
  let extraction: Extraction;
  let usage: Usage | undefined;
  try {
    ({ extraction, usage } = await (extractor as import("../adapters/ai/index.js").Extractor).extract({ image: redacted, mediaType: "image/png", ocrText, categoryHint: ctx.category, locale: ctx.locale }));
  } catch (err) {
    log.warn({ extractionId, err: (err as Error).message }, "extractor failed; using local rules");
    await recordUsage(ctx.seller_id, extractor.name, undefined, false);
    ({ extraction } = await localExtractor.extract({ image: redacted, mediaType: "image/png", ocrText, categoryHint: ctx.category, locale: ctx.locale }));
    notes.push(MSG.fallback[ctx.locale]);
  }
  if (extractor.name !== "local" || usage) await recordUsage(ctx.seller_id, extractor.name, usage, true);

  // 3. Merge into the draft. Seller-entered values always win; identifiers are dropped.
  await tx(SYSTEM, async (db) => {
    const l = await one(db, "SELECT specs, status FROM listings WHERE id = $1 FOR UPDATE", [ctx.listing_id]);
    const specs: Specs = { ...l.specs };
    for (const [key, f] of Object.entries(extraction.fields)) {
      if (!f || looksLikeIdentifier(f.value)) continue;
      if (specs[key]?.source === "seller") continue;
      specs[key] = { value: f.value, source: "ai", confidence: f.confidence, confirmed: false, ...(f.note ? { note: f.note } : {}) };
    }
    if (l.status === "draft") await db.query("UPDATE listings SET specs = $2, updated_at = now() WHERE id = $1", [ctx.listing_id, specs]);
    await db.query(
      "UPDATE ai_extractions SET status = 'done', result = $2, redactions = $3, finished_at = now() WHERE id = $1",
      [extractionId, { category: extraction.category, fields: extraction.fields, notes: [...extraction.notes, ...notes] }, redactions],
    );
    await notify(db, ctx.seller_id, "ai.done", NOTIFY.aiDone, {}, `/sell/${ctx.listing_id}`);
  });
}

async function withinBudget(): Promise<boolean> {
  return tx(SYSTEM, async (db) => {
    const ai = await getSetting<{ daily_budget_cents: number; enabled: boolean }>(db, "ai");
    const spent = await one(db, "SELECT coalesce(sum(cost_microusd), 0)::bigint AS s FROM ai_usage WHERE created_at > date_trunc('day', now())");
    const budgetMicro = (ai?.daily_budget_cents ?? config.AI_DAILY_BUDGET_CENTS) * 10_000;
    return ai?.enabled !== false && spent.s < budgetMicro;
  });
}

async function recordUsage(userId: string, provider: string, usage: Usage | undefined, ok: boolean) {
  await tx(SYSTEM, (db) =>
    db.query("INSERT INTO ai_usage (user_id, provider, model, input_tokens, output_tokens, cost_microusd, ok) VALUES ($1, $2, $3, $4, $5, $6, $7)", [
      userId, provider, usage?.model ?? null, usage?.inputTokens ?? 0, usage?.outputTokens ?? 0, usage?.costMicroUsd ?? 0, ok,
    ]),
  );
}
