// What search engines and link previews see. The store is a single-page app, so the server fills the page's
// <head> per URL: a real title and description, an Open Graph image (WhatsApp, X, iMessage previews), a canonical
// link, and schema.org data (a Product with its Offer for listings), plus robots.txt and a sitemap.

import type { FastifyInstance } from "fastify";
import { readFileSync } from "node:fs";
import path from "node:path";
import { config } from "../config.js";
import { cached } from "../lib/cache.js";
import { ANON, many, one, tx } from "../lib/db.js";
import { publicListing } from "./catalog.js";

type Meta = { title: string; description: string; image?: string; type?: string; jsonLd?: unknown[]; noindex?: boolean };

const SITE = "Walashy";
const DEFAULT: Meta = {
  title: "Walashy · سوق الجوالات المستعملة والجديدة في السعودية",
  description: "بيع وشراء الجوالات المستعملة والجديدة في السعودية: حالة مصنّفة، دليل أسعار عادل، وتواصل مباشر مع البائع بدون عمولة.",
  image: "/promo/walashy-poster.jpg",
};
const PAGES: Record<string, Meta> = {
  "/help": { title: "المساعدة · Walashy", description: "إجابات عن الشراء والبيع والتواصل والصفقات في Walashy." },
  "/about": { title: "عن Walashy", description: "Walashy سوق سعودي مجاني للجوالات الجديدة والمستعملة: تواصل مباشر وصفقات موثّقة." },
  "/contact": { title: "تواصل معنا · Walashy", description: "تواصل مع فريق Walashy بخصوص الصفقات والإعلانات والحسابات." },
  "/terms": { title: "الشروط والأحكام · Walashy", description: "شروط استخدام Walashy للبائعين والمشترين." },
  "/privacy": { title: "سياسة الخصوصية · Walashy", description: "كيف يجمع Walashy بياناتك ويستخدمها ويحميها." },
  "/safety": { title: "الشراء والبيع بأمان · Walashy", description: "كيف تقابل البائع وتفحص الجوال وتدفع بأمان، وماذا تفعل إذا حدثت مشكلة." },
};
// Personal or transactional pages stay out of search results.
const PRIVATE = /^\/(admin|account|orders|inbox|sell|cart|checkout|offers|offer|favorites|saved|notifications|support|signin|r)(\/|$)/;

const CONDITION_SCHEMA: Record<string, string> = {
  new: "https://schema.org/NewCondition",
  like_new: "https://schema.org/UsedCondition",
  good: "https://schema.org/UsedCondition",
  fair: "https://schema.org/UsedCondition",
  for_parts: "https://schema.org/DamagedCondition",
};
const CONDITION_AR: Record<string, string> = { new: "جديد بالكرتونة", like_new: "كالجديد", good: "جيد", fair: "مقبول", for_parts: "قطع غيار" };

const origin = () => config.PUBLIC_URL.replace(/\/$/, "");
const abs = (p: string) => (p.startsWith("http") ? p : `${origin()}${p}`);
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const sar = (cents: number) => (cents / 100).toFixed(2);

let shell: string | null = null;
function indexHtml() {
  shell ??= readFileSync(path.join(path.resolve(config.WEB_DIST), "index.html"), "utf8");
  return shell;
}

async function metaFor(pathname: string): Promise<Meta> {
  if (PRIVATE.test(pathname)) return { ...DEFAULT, noindex: true };
  if (PAGES[pathname]) return { ...DEFAULT, ...PAGES[pathname] };
  const listing = pathname.match(/^\/l\/([0-9a-f-]{36})$/)?.[1];
  if (listing) {
    const l = await publicListing(listing);
    if (!l) return { ...DEFAULT, noindex: true };
    const price = `${sar(l.priceCents)} ${l.currency}`;
    const url = abs(`/l/${l.id}`);
    return {
      title: `${l.title} · ${price} · ${SITE}`,
      description: `${l.title} بحالة ${CONDITION_AR[l.condition] ?? l.condition} بسعر ${price} في ${l.city}. تواصل مباشر مع البائع وبدون عمولة${l.savingsPct ? `، أقل من سعره جديداً بـ ${l.savingsPct}٪` : ""}.`,
      image: l.photos[0]?.url,
      type: "product",
      jsonLd: [
        {
          "@context": "https://schema.org",
          "@type": "Product",
          name: l.title,
          image: l.photos.slice(0, 6).map((p) => abs(p.url)),
          brand: l.brand ? { "@type": "Brand", name: l.brand } : undefined,
          sku: l.id,
          itemCondition: CONDITION_SCHEMA[l.condition],
          description: l.description || undefined,
          offers: {
            "@type": "Offer",
            url,
            price: sar(l.priceCents),
            priceCurrency: l.currency,
            itemCondition: CONDITION_SCHEMA[l.condition],
            availability: l.status === "active" && l.quantityAvailable > 0 ? "https://schema.org/InStock" : "https://schema.org/SoldOut",
            seller: { "@type": l.seller.business ? "Organization" : "Person", name: l.seller.business?.name ?? l.seller.displayName },
            areaServed: "SA",
          },
        },
      ],
    };
  }
  const seller = pathname.match(/^\/s\/([0-9a-f-]{36})$/)?.[1];
  if (seller) {
    const s = await tx(ANON, (db) => one(db, "SELECT display_name, city FROM public_profiles WHERE id = $1", [seller]));
    if (!s) return { ...DEFAULT, noindex: true };
    return { ...DEFAULT, title: `${s.display_name} · ${SITE}`, description: `جوالات ${s.display_name}${s.city ? ` في ${s.city}` : ""} على Walashy، مع تقييمات المشترين.` };
  }
  if (pathname === "/" || pathname === "/welcome") {
    return {
      ...DEFAULT,
      jsonLd: [
        { "@context": "https://schema.org", "@type": "Organization", name: SITE, url: origin(), logo: abs("/icon.svg") },
        {
          "@context": "https://schema.org",
          "@type": "WebSite",
          name: SITE,
          url: origin(),
          inLanguage: ["ar", "en"],
          potentialAction: { "@type": "SearchAction", target: `${origin()}/?q={search_term_string}`, "query-input": "required name=search_term_string" },
        },
      ],
    };
  }
  return DEFAULT;
}

/** The <title>, description and extra head tags for a URL. */
export async function headFor(url: string) {
  const pathname = url.split("?")[0].replace(/\/+$/, "") || "/";
  // A database hiccup must never break the page itself.
  const meta: Meta = await metaFor(pathname).catch(() => DEFAULT);
  const tags = [
    `<link rel="canonical" href="${esc(abs(pathname))}" />`,
    `<meta property="og:site_name" content="${SITE}" />`,
    `<meta property="og:title" content="${esc(meta.title)}" />`,
    `<meta property="og:description" content="${esc(meta.description)}" />`,
    `<meta property="og:type" content="${meta.type ?? "website"}" />`,
    `<meta property="og:url" content="${esc(abs(pathname))}" />`,
    `<meta property="og:locale" content="ar_SA" />`,
    meta.image ? `<meta property="og:image" content="${esc(abs(meta.image))}" />` : "",
    `<meta name="twitter:card" content="${meta.image ? "summary_large_image" : "summary"}" />`,
    meta.noindex ? `<meta name="robots" content="noindex" />` : "",
    ...(meta.jsonLd ?? []).map((j) => `<script type="application/ld+json">${JSON.stringify(j).replace(/</g, "\\u003c")}</script>`),
  ].filter(Boolean);
  return { title: meta.title, description: meta.description, tags };
}

/** index.html with this URL's head filled in. */
export async function renderPage(url: string): Promise<string> {
  const { title, description, tags } = await headFor(url);
  return indexHtml()
    .replace(/<title>[^<]*<\/title>/, `<title>${esc(title)}</title>`)
    .replace(/<meta name="description" content="[^"]*" \/>/, `<meta name="description" content="${esc(description)}" />`)
    .replace("</head>", `    ${tags.join("\n    ")}\n  </head>`);
}

export async function seoRoutes(app: FastifyInstance) {
  app.get("/robots.txt", async (_req, reply) => {
    reply.type("text/plain").header("Cache-Control", "public, max-age=3600");
    return [
      "User-agent: *",
      "Allow: /",
      ...["/admin", "/api/", "/account", "/inbox", "/sell", "/saved", "/favorites", "/notifications", "/support", "/signin", "/r/"].map((p) => `Disallow: ${p}`),
      "",
      `Sitemap: ${origin()}/sitemap.xml`,
      "",
    ].join("\n");
  });

  app.get("/sitemap.xml", async (_req, reply) => {
    const xml = await cached("sitemap", 10 * 60_000, async () => {
      const { listings, sellers } = await tx(ANON, async (db) => ({
        listings: await many(db, "SELECT id, updated_at FROM listings WHERE status = 'active' ORDER BY updated_at DESC LIMIT 20000"),
        sellers: await many(
          db,
          "SELECT p.id, max(l.updated_at) AS updated_at FROM public_profiles p JOIN listings l ON l.seller_id = p.id AND l.status = 'active' GROUP BY p.id LIMIT 5000",
        ),
      }));
      const url = (loc: string, lastmod?: Date, priority?: string) =>
        `<url><loc>${esc(abs(loc))}</loc>${lastmod ? `<lastmod>${new Date(lastmod).toISOString()}</lastmod>` : ""}${priority ? `<priority>${priority}</priority>` : ""}</url>`;
      return [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
        url("/", undefined, "1.0"),
        ...Object.keys(PAGES).map((p) => url(p, undefined, "0.3")),
        ...listings.map((l) => url(`/l/${l.id}`, l.updated_at, "0.8")),
        ...sellers.map((s) => url(`/s/${s.id}`, s.updated_at, "0.5")),
        "</urlset>",
      ].join("\n");
    });
    reply.type("application/xml").header("Cache-Control", "public, max-age=600");
    return xml;
  });
}
