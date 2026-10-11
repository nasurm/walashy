import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { publicMediaUrl, storage } from "../adapters/storage/index.js";
import { audit } from "../lib/audit.js";
import { cached, invalidateCatalog } from "../lib/cache.js";
import { ANON, SYSTEM, many, one, tx } from "../lib/db.js";
import { badRequest, notFound } from "../lib/errors.js";
import { formatMoney, registerTranslations } from "../lib/i18n.js";
import { processBanner } from "../lib/images.js";
import { rateLimit } from "../lib/ratelimit.js";
import { actorOf, idParam, parse, requireStaff } from "../http.js";
import { readUpload } from "./listings.js";

// The home page slideshow. Staff add slides (a picture per language, or a text slide in a house style),
// each with an optional button linking inside the store and optional start/end dates for campaigns.
// With no slides set up, the store shows built-in ones made from real data so the page is never empty.

type Lang = "ar" | "en";
const LINK = z
  .string()
  .trim()
  .max(300)
  .regex(/^\/(?![/\\])/, "Links must stay inside the store, like /?brand=Apple or /sell/new.");
const text = (max: number) => z.string().trim().max(max);
const bannerBody = z.object({
  titleAr: text(80), titleEn: text(80),
  showText: z.boolean(),
  subtitleAr: text(160), subtitleEn: text(160),
  ctaAr: text(30), ctaEn: text(30),
  link: LINK,
  theme: z.enum(["ink", "green", "light"]),
  startsAt: z.iso.datetime({ offset: true }).nullable(),
  endsAt: z.iso.datetime({ offset: true }).nullable(),
  visible: z.boolean(),
}).refine((b) => b.titleAr || b.titleEn, "Give the banner a title. It's read out to people who can't see the picture.");

const MSG = { dates: "The end date must be after the start date.", noImage: "This banner has no picture in that language." };
registerTranslations({
  [MSG.dates]: "يجب أن يكون تاريخ الانتهاء بعد تاريخ البدء.",
  "Give the banner a title. It's read out to people who can't see the picture.": "أعطِ البانر عنواناً، فهو يُقرأ لمن لا يرى الصورة.",
  [MSG.noImage]: "لا توجد صورة لهذا البانر بهذه اللغة.",
  "Links must stay inside the store, like /?brand=Apple or /sell/new.": "يجب أن يبقى الرابط داخل المتجر، مثل ‎/?brand=Apple أو ‎/sell/new.",
  "This picture is too narrow for a banner. Use one at least 800 pixels wide (1600×500 is ideal).": "الصورة ضيقة على البانر. استخدم صورة لا يقل عرضها عن ٨٠٠ بكسل (المثالي ١٦٠٠×٥٠٠).",
});

const imageUrl = (id: string, lang: Lang, size: "wide" | "small", version: Date) => `/api/banners/${id}/${lang}/${size}?v=${version.getTime()}`;

function view(b: any) {
  const img = (lang: Lang) => (b[`image_${lang}`] ? { wide: imageUrl(b.id, lang, "wide", b.updated_at), small: imageUrl(b.id, lang, "small", b.updated_at) } : null);
  return {
    id: b.id,
    title: { ar: b.title_ar, en: b.title_en },
    subtitle: { ar: b.subtitle_ar, en: b.subtitle_en },
    cta: { ar: b.cta_ar, en: b.cta_en },
    link: b.link,
    theme: b.theme,
    showText: b.show_text,
    image: { ar: img("ar"), en: img("en") },
  };
}

/** Text slides from what's in the store right now, until staff add their own. */
async function builtInSlides() {
  const best = await tx(ANON, (db) =>
    one(
      db,
      `SELECT l.id, l.price_cents, l.currency, pr.brand, pr.model, pr.storage_gb,
              round((1 - l.price_cents::numeric / pr.new_price_cents) * 100)::int AS pct,
              (SELECT m.id FROM media m WHERE m.listing_id = l.id AND m.kind = 'photo' AND m.is_public ORDER BY m.position LIMIT 1) AS cover_id
       FROM listings l JOIN products pr ON pr.id = l.product_id
       WHERE l.status = 'active' AND pr.new_price_cents > l.price_cents AND l.condition <> 'for_parts'
       ORDER BY 1 - l.price_cents::numeric / pr.new_price_cents DESC LIMIT 1`,
    ),
  );
  const slides: any[] = [];
  if (best && best.pct >= 10) {
    const model = best.model.toLowerCase().startsWith(best.brand.toLowerCase()) ? best.model : `${best.brand} ${best.model}`;
    const name = [model, best.storage_gb ? `${best.storage_gb} GB` : null].filter(Boolean).join(" ");
    slides.push({
      id: "builtin-deal",
      title: { ar: `${name} بـ ${formatMoney(best.price_cents, best.currency, "ar", "app")}`, en: `${name} for ${formatMoney(best.price_cents, best.currency, "en", "app")}` },
      subtitle: { ar: `وفّر ${best.pct}٪ عن سعره جديداً. أفضل توفير في المتجر الآن.`, en: `Save ${best.pct}% against buying it new. The biggest saving in the store right now.` },
      cta: { ar: "شاهده", en: "See it" },
      link: `/l/${best.id}`,
      theme: "light",
      showText: true,
      image: { ar: null, en: null },
      photo: best.cover_id ? publicMediaUrl(best.cover_id, "full") : null,
    });
  }
  slides.push(
    {
      id: "builtin-sell",
      title: { ar: "بِع جوالك في ٣ دقائق", en: "Sell your phone in 3 minutes" },
      subtitle: { ar: "صوّر شاشة «حول الجهاز» ونعبّي التفاصيل، وتشوف عروض المشترين قبل لا تحدد سعرك.", en: "Screenshot the About screen and we fill in the details. See what buyers offer before you set a price." },
      cta: { ar: "اعرض جوالك", en: "List your phone" },
      link: "/sell/new",
      theme: "ink",
      showText: true,
      image: { ar: null, en: null },
    },
    {
      id: "builtin-about",
      title: { ar: "لقطتك الجاية هنا", en: "Your next find is here" },
      subtitle: { ar: "حالة كل جوال واضحة، وفلوسك محفوظة لين تستلم، ورقمك ما يطلع لأحد.", en: "Every phone's condition is clear, your money is held until you receive it, and your number stays private." },
      cta: { ar: "تعرّف على Walashy", en: "About Walashy" },
      link: "/welcome",
      theme: "green",
      showText: true,
      image: { ar: null, en: null },
    },
  );
  return slides;
}

function staffAudit(req: FastifyRequest, action: string, id: string, details: Record<string, unknown> = {}) {
  return { actorId: req.user!.id, actorType: "staff" as const, action, targetType: "banner", targetId: id, details: { ...details, role: req.user!.staffRole }, ip: req.ip, requestId: req.id };
}

const toRow = (b: z.infer<typeof bannerBody>) => [
  b.titleAr, b.titleEn, b.subtitleAr, b.subtitleEn, b.ctaAr, b.ctaEn, b.link, b.theme, b.startsAt, b.endsAt, b.visible, b.showText,
];

export async function bannerRoutes(app: FastifyInstance) {
  // What the home page shows now: live slides in order, else the built-in ones.
  app.get("/api/banners", async (_req, reply) => {
    reply.header("Cache-Control", "public, max-age=60, s-maxage=120");
    return cached("banners", 60_000, async () => {
      const rows = await tx(ANON, (db) =>
        many(
          db,
          `SELECT * FROM banners WHERE visible AND (starts_at IS NULL OR starts_at <= now()) AND (ends_at IS NULL OR ends_at > now())
           ORDER BY position, created_at`,
        ),
      );
      return rows.length ? { slides: rows.map(view), builtIn: false } : { slides: await builtInSlides(), builtIn: true };
    });
  });

  app.get("/api/banners/:id/:lang/:size", async (req, reply) => {
    const { id, lang, size } = parse(z.object({ id: z.uuid(), lang: z.enum(["ar", "en"]), size: z.enum(["wide", "small"]) }), req.params);
    const b = await tx(ANON, (db) => one(db, `SELECT image_${lang} AS key FROM banners WHERE id = $1`, [id]));
    const buf = b?.key && (await storage.get(`${b.key}/${size}.webp`));
    if (!buf) throw notFound();
    reply.header("Cache-Control", "public, max-age=604800, immutable"); // the URL carries a version
    reply.header("Content-Type", "image/webp");
    reply.header("X-Content-Type-Options", "nosniff");
    return reply.send(buf);
  });

  // ---- Staff ----
  app.get("/api/admin/banners", async (req) => {
    requireStaff(req);
    const rows = await tx(actorOf(req), (db) => many(db, "SELECT * FROM banners ORDER BY position, created_at"));
    return {
      banners: rows.map((b) => ({
        ...view(b),
        startsAt: b.starts_at,
        endsAt: b.ends_at,
        visible: b.visible,
        hasImage: { ar: !!b.image_ar, en: !!b.image_en },
      })),
    };
  });

  app.post("/api/admin/banners", async (req) => {
    requireStaff(req, ["admin"]);
    const body = parse(bannerBody, req.body);
    if (body.startsAt && body.endsAt && body.endsAt <= body.startsAt) throw badRequest(MSG.dates);
    const id = await tx(actorOf(req), async (db) => {
      const row = await one(
        db,
        `INSERT INTO banners (title_ar, title_en, subtitle_ar, subtitle_en, cta_ar, cta_en, link, theme, starts_at, ends_at, visible, show_text, position)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, (SELECT coalesce(max(position) + 1, 0) FROM banners)) RETURNING id`,
        toRow(body),
      );
      await audit(db, staffAudit(req, "admin.banner.created", row.id, { titleAr: body.titleAr }));
      return row.id as string;
    });
    invalidateCatalog();
    return { id };
  });

  app.put("/api/admin/banners/:id", async (req) => {
    requireStaff(req, ["admin"]);
    const { id } = parse(idParam, req.params);
    const body = parse(bannerBody, req.body);
    if (body.startsAt && body.endsAt && body.endsAt <= body.startsAt) throw badRequest(MSG.dates);
    await tx(actorOf(req), async (db) => {
      const r = await db.query(
        `UPDATE banners SET title_ar = $2, title_en = $3, subtitle_ar = $4, subtitle_en = $5, cta_ar = $6, cta_en = $7, link = $8, theme = $9,
           starts_at = $10, ends_at = $11, visible = $12, show_text = $13, updated_at = now() WHERE id = $1`,
        [id, ...toRow(body)],
      );
      if (!r.rowCount) throw notFound();
      await audit(db, staffAudit(req, "admin.banner.updated", id));
    });
    invalidateCatalog();
    return { ok: true };
  });

  app.patch("/api/admin/banners/:id", async (req) => {
    requireStaff(req, ["admin"]);
    const { id } = parse(idParam, req.params);
    const { visible } = parse(z.object({ visible: z.boolean() }), req.body);
    await tx(actorOf(req), async (db) => {
      const r = await db.query("UPDATE banners SET visible = $2, updated_at = now() WHERE id = $1", [id, visible]);
      if (!r.rowCount) throw notFound();
      await audit(db, staffAudit(req, visible ? "admin.banner.shown" : "admin.banner.hidden", id));
    });
    invalidateCatalog();
    return { ok: true };
  });

  app.put("/api/admin/banners-order", async (req) => {
    requireStaff(req, ["admin"]);
    const { ids } = parse(z.object({ ids: z.array(z.uuid()).min(1).max(100) }), req.body);
    await tx(actorOf(req), async (db) => {
      await db.query("UPDATE banners b SET position = o.i - 1 FROM unnest($1::uuid[]) WITH ORDINALITY AS o(id, i) WHERE b.id = o.id", [ids]);
      await audit(db, staffAudit(req, "admin.banner.reordered", ids[0]!, { ids }));
    });
    invalidateCatalog();
    return { ok: true };
  });

  app.delete("/api/admin/banners/:id", async (req) => {
    requireStaff(req, ["admin"]);
    const { id } = parse(idParam, req.params);
    const keys = await tx(actorOf(req), async (db) => {
      const b = await one(db, "DELETE FROM banners WHERE id = $1 RETURNING image_ar, image_en", [id]);
      if (!b) throw notFound();
      await audit(db, staffAudit(req, "admin.banner.deleted", id));
      return [b.image_ar, b.image_en].filter(Boolean) as string[];
    });
    for (const k of keys) for (const f of ["wide", "small"]) await storage.delete(`${k}/${f}.webp`).catch(() => {});
    invalidateCatalog();
    return { ok: true };
  });

  // One picture per language (Arabic and English text is usually part of the picture).
  app.post("/api/admin/banners/:id/image/:lang", async (req) => {
    requireStaff(req, ["admin"]);
    const { id, lang } = parse(z.object({ id: z.uuid(), lang: z.enum(["ar", "en"]) }), req.params);
    await rateLimit([{ key: `banner:upload:${req.user!.id}:1h`, max: 60, windowSec: 3600 }]);
    const exists = await tx(SYSTEM, (db) => one(db, "SELECT 1 FROM banners WHERE id = $1", [id]));
    if (!exists) throw notFound();
    const img = await processBanner(await readUpload(req));
    const key = `banners/${id}/${lang}-${Date.now()}`;
    await storage.put(`${key}/wide.webp`, img.wide);
    await storage.put(`${key}/small.webp`, img.small);
    const old = await tx(actorOf(req), async (db) => {
      const prev = await one(db, `SELECT image_${lang} AS key FROM banners WHERE id = $1`, [id]);
      await db.query(`UPDATE banners SET image_${lang} = $2, updated_at = now() WHERE id = $1`, [id, key]);
      await audit(db, staffAudit(req, "admin.banner.image", id, { lang }));
      return prev?.key as string | null;
    });
    if (old) for (const f of ["wide", "small"]) await storage.delete(`${old}/${f}.webp`).catch(() => {});
    invalidateCatalog();
    return { ok: true };
  });

  app.delete("/api/admin/banners/:id/image/:lang", async (req) => {
    requireStaff(req, ["admin"]);
    const { id, lang } = parse(z.object({ id: z.uuid(), lang: z.enum(["ar", "en"]) }), req.params);
    const old = await tx(actorOf(req), async (db) => {
      const prev = await one(db, `SELECT image_${lang} AS key FROM banners WHERE id = $1`, [id]);
      if (!prev?.key) throw badRequest(MSG.noImage);
      await db.query(`UPDATE banners SET image_${lang} = NULL, updated_at = now() WHERE id = $1`, [id]);
      await audit(db, staffAudit(req, "admin.banner.image_removed", id, { lang }));
      return prev.key as string;
    });
    for (const f of ["wide", "small"]) await storage.delete(`${old}/${f}.webp`).catch(() => {});
    invalidateCatalog();
    return { ok: true };
  });
}
