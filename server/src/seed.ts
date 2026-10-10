/**
 * Sample data for local development and demos. Idempotent: does nothing if already seeded.
 * Creates demo users (printed below), listings with generated photos in every required view,
 * an authorized buyer offer, and sample About-screen screenshots in ./seed for the AI flow.
 * Never run against production.
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { setSandboxDeliverer, SandboxPaymentProvider, sandboxPageAction } from "./adapters/payments/sandbox.js";
import { storage } from "./adapters/storage/index.js";
import { config } from "./config.js";
import { encrypt, lookupHash, sha256 } from "./lib/crypto.js";
import { SYSTEM, one, pool, tx } from "./lib/db.js";
import { processPhoto } from "./lib/images.js";
import { normalizePhone } from "./lib/phone.js";
import { applyPaymentEvent } from "./modules/commerce.js";
import { PHOTO_VIEWS, buildTitle, productSlug, storageGb, type Category, type Specs } from "./modules/listing-rules.js";

if (config.NODE_ENV === "production") {
  console.error("Refusing to seed a production database.");
  process.exit(1);
}

// Demo numbers use the reserved-looking +966 50 000 xxxx range. In development no SMS is sent:
// the code is shown on the sign-in screen.
const USERS = [
  { key: "admin", phone: config.ADMIN_PHONE ?? "+966500009999", name: "Walashy Admin", city: "Riyadh", staff: "admin", seller: "unverified", locale: "en" },
  { key: "nile", phone: "+966500001001", name: "متجر الجوالات", city: "الرياض", staff: null, seller: "verified", locale: "ar" },
  { key: "sara", phone: "+966500001002", name: "سارة", city: "جدة", staff: null, seller: "unverified", locale: "ar" },
  { key: "techhub", phone: "+966500001003", name: "TechHub Laptops", city: "الدمام", staff: null, seller: "verified", locale: "en" },
  { key: "omar", phone: "+966500002001", name: "عمر", city: "الرياض", staff: null, seller: "unverified", locale: "ar" },
] as const;

type L = {
  seller: (typeof USERS)[number]["key"];
  category: Category;
  specs: Record<string, string>;
  condition: string;
  defects?: string;
  accessories: string[];
  description: string;
  price: number;
  qty: number;
  delivery: boolean;
  fee: number;
  color: string;
  ai?: boolean;
};

// Prices in halalas (1 SAR = 100).
const LISTINGS: L[] = [
  { seller: "nile", category: "phone", specs: { brand: "Apple", model: "iPhone 13", storage: "128 GB", os_version: "17.5.1", battery_health: "89%" }, condition: "like_new", accessories: ["العلبة الأصلية", "الكابل"], description: "استخدام نظيف مع كفر وحماية شاشة من أول يوم. ضمان فحص ٧ أيام.", price: 159900, qty: 14, delivery: true, fee: 2500, color: "#2b4c7e", ai: true },
  { seller: "nile", category: "phone", specs: { brand: "Apple", model: "iPhone 13", storage: "256 GB", os_version: "17.4" }, condition: "good", defects: "خدوش خفيفة على الإطار.", accessories: ["الكابل"], description: "", price: 174900, qty: 3, delivery: true, fee: 2500, color: "#7a2b3c" },
  { seller: "sara", category: "phone", specs: { brand: "Samsung", model: "Galaxy S21", model_number: "SM-G991B", storage: "128 GB", ram: "8 GB", os_version: "Android 14" }, condition: "fair", defects: "شرخ صغير في الزاوية السفلية للزجاج الخلفي. الشاشة سليمة تماماً.", accessories: ["الشاحن"], description: "البطارية ممتازة، الجهاز نظيف.", price: 89900, qty: 1, delivery: false, fee: 0, color: "#3c3c46" },
  { seller: "sara", category: "phone", specs: { brand: "Google", model: "Pixel 7", storage: "128 GB", color: "Snow" }, condition: "good", accessories: ["العلبة الأصلية", "الشاحن", "الكابل"], description: "", price: 109900, qty: 1, delivery: true, fee: 2000, color: "#d9d4c7" },
  { seller: "techhub", category: "laptop", specs: { brand: "Lenovo", model: "ThinkPad T14 Gen 2", processor: "Intel Core i5-1145G7", ram: "16 GB", storage: "512 GB", os_version: "Windows 11 Pro", screen_size: "14\"" }, condition: "good", accessories: ["Charger"], description: "Ex-corporate fleet, refurbished and tested. Bulk orders welcome; VAT invoice available.", price: 219900, qty: 25, delivery: true, fee: 0, color: "#202124", ai: true },
  { seller: "techhub", category: "laptop", specs: { brand: "Apple", model: "MacBook Air", processor: "Apple M1", ram: "8 GB", storage: "256 GB", screen_size: "13.3\"", year: "2020" }, condition: "like_new", accessories: ["Original box", "Charger"], description: "", price: 249900, qty: 2, delivery: true, fee: 3000, color: "#b9bcc2" },
];

function deviceSvg(category: Category, view: string, color: string, label: string) {
  const W = 1200;
  const H = 900;
  const bg = `<rect width="${W}" height="${H}" fill="#e9e6df"/><rect y="${H * 0.72}" width="${W}" height="${H * 0.28}" fill="#dcd8cf"/>`;
  const screenOn = `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#3a7bd5"/><stop offset="1" stop-color="#00d2a8"/></linearGradient></defs>`;
  let body: string;
  if (category === "phone") {
    if (view === "left" || view === "right") {
      body = `<rect x="560" y="140" width="80" height="620" rx="30" fill="${color}"/><rect x="${view === "left" ? 548 : 640}" y="280" width="12" height="70" rx="4" fill="#555"/><rect x="${view === "left" ? 548 : 640}" y="370" width="12" height="110" rx="4" fill="#555"/>`;
    } else if (view === "back") {
      body = `<rect x="430" y="110" width="340" height="680" rx="52" fill="${color}"/><rect x="460" y="140" width="150" height="150" rx="34" fill="#00000033"/><circle cx="505" cy="185" r="32" fill="#111"/><circle cx="565" cy="245" r="32" fill="#111"/><circle cx="600" cy="560" r="36" fill="#ffffff22"/>`;
    } else {
      const screen = view === "screen_on" ? `fill="url(#g)"` : `fill="#0c0d10"`;
      const icons = view === "screen_on" ? Array.from({ length: 16 }, (_, i) => `<rect x="${478 + (i % 4) * 66}" y="${230 + Math.floor(i / 4) * 80}" width="46" height="46" rx="12" fill="#ffffffaa"/>`).join("") : "";
      body = `${screenOn}<rect x="430" y="110" width="340" height="680" rx="52" fill="${color}"/><rect x="446" y="126" width="308" height="648" rx="40" ${screen}/>${icons}<rect x="560" y="140" width="80" height="22" rx="11" fill="#000"/>`;
    }
  } else {
    if (view === "lid") body = `<rect x="250" y="220" width="700" height="460" rx="24" fill="${color}"/><circle cx="600" cy="450" r="40" fill="#ffffff22"/>`;
    else if (view === "keyboard") body = `<rect x="200" y="200" width="800" height="520" rx="20" fill="${color}"/>${Array.from({ length: 48 }, (_, i) => `<rect x="${240 + (i % 12) * 60}" y="${240 + Math.floor(i / 12) * 60}" width="50" height="50" rx="6" fill="#ffffff22"/>`).join("")}<rect x="460" y="520" width="280" height="170" rx="12" fill="#ffffff18"/>`;
    else if (view === "ports_left" || view === "ports_right") body = `<rect x="150" y="380" width="900" height="70" rx="14" fill="${color}"/>${[0, 1, 2].map((i) => `<rect x="${view === "ports_left" ? 220 + i * 110 : 760 + i * 90}" y="400" width="70" height="26" rx="8" fill="#111"/>`).join("")}`;
    else if (view === "bottom") body = `<rect x="250" y="220" width="700" height="460" rx="24" fill="${color}"/>${[0, 1, 2, 3].map((i) => `<circle cx="${i % 2 ? 900 : 300}" cy="${i < 2 ? 270 : 630}" r="18" fill="#111"/>`).join("")}<rect x="480" y="560" width="240" height="60" rx="6" fill="#ffffff55"/>`;
    else body = `${screenOn}<rect x="270" y="150" width="660" height="440" rx="20" fill="${color}"/><rect x="292" y="172" width="616" height="396" rx="8" fill="url(#g)"/><path d="M180 600h840l-60 90H240z" fill="${color}"/>`;
  }
  const tag = `<text x="40" y="70" font-family="Arial" font-size="34" fill="#00000066">${label}</text>`;
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${bg}${body}${tag}</svg>`);
}

/** Renders a device illustration and adds fine grain so it reads like a real (sharp) photo. */
async function devicePhoto(category: Category, view: string, color: string, label: string) {
  const base = await sharp(deviceSvg(category, view, color, label)).png().toBuffer();
  const grain = await sharp({ create: { width: 1200, height: 900, channels: 4, background: { r: 128, g: 128, b: 128, alpha: 0.18 }, noise: { type: "gaussian", mean: 128, sigma: 40 } } }).png().toBuffer();
  return sharp(base).composite([{ input: grain, blend: "overlay" }]).jpeg({ quality: 88 }).toBuffer();
}

async function aboutScreenshot(rows: [string, string][], rtl: boolean, title: string) {
  const W = 1170;
  const H = 260 + rows.length * 120;
  const lines = rows
    .map(([k, v], i) => {
      const y = 260 + i * 120;
      const [lx, la, vx, va] = rtl ? [W - 70, "end", 70, "start"] : [70, "start", W - 70, "end"];
      return `<rect x="40" y="${y - 70}" width="${W - 80}" height="110" fill="#fff"/><text x="${lx}" y="${y}" text-anchor="${la}" font-size="44" fill="#111">${k}</text><text x="${vx}" y="${y}" text-anchor="${va}" font-size="44" fill="#6b6b70">${v}</text>`;
    })
    .join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect width="100%" height="100%" fill="#f2f2f7"/><text x="${W / 2}" y="120" text-anchor="middle" font-family="Arial" font-size="54" font-weight="bold">${title}</text><g font-family="Arial">${lines}</g></svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

/** Sample screenshots are a convenience; skip them where the filesystem is read-only (containers). */
async function saveSample(file: string, data: Buffer) {
  await writeFile(file, data).catch(() => console.warn(`could not write ${file} (skipped)`));
}

async function main() {
  // Sandbox events are applied in-process while seeding (the API may not be running).
  setSandboxDeliverer(async (raw) => {
    await applyPaymentEvent(JSON.parse(raw));
    return true;
  });

  const done = await tx(SYSTEM, (db) => one(db, "SELECT value FROM settings WHERE key = 'seeded'"));
  if (done) {
    console.log("Already seeded. To start over: docker compose down -v && docker compose up -d db && npm run migrate && npm run seed");
    return;
  }

  const ids: Record<string, string> = {};
  await tx(SYSTEM, async (db) => {
    for (const u of USERS) {
      const e164 = normalizePhone(u.phone);
      const row = await one(
        db,
        `INSERT INTO users (phone_hash, phone_enc, phone_last4, display_name, city, staff_role, seller_status, locale)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (phone_hash) DO UPDATE SET display_name = EXCLUDED.display_name RETURNING id`,
        [lookupHash(e164), encrypt(e164), e164.slice(-4), u.name, u.city, u.staff, u.seller, u.locale],
      );
      ids[u.key] = row.id;
    }
  });

  const listingIds: string[] = [];
  for (const [n, l] of LISTINGS.entries()) {
    const specs: Specs = Object.fromEntries(
      Object.entries(l.specs).map(([k, v]) => [k, { value: v, source: l.ai && k !== "battery_health" ? "ai" : "seller", confidence: "high", confirmed: true }]),
    ) as Specs;
    const sgb = storageGb(l.specs.storage);
    const slug = productSlug(l.category, l.specs.brand, l.specs.model, sgb);
    const seller = USERS.find((u) => u.key === l.seller)!;
    const id = await tx(SYSTEM, async (db) => {
      await db.query("INSERT INTO products (category, brand, model, storage_gb, slug) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (slug) DO NOTHING", [l.category, l.specs.brand, l.specs.model, sgb, slug]);
      const product = await one(db, "SELECT id FROM products WHERE slug = $1", [slug]);
      const row = await one(
        db,
        `INSERT INTO listings (seller_id, product_id, category, brand, model, title, specs, condition, defects, accessories, description, price_cents, currency,
           quantity_total, quantity_available, city, pickup_available, delivery_available, delivery_fee_cents, delivery_days, status, listing_mode, published_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$14,$15,true,$16,$17,3,'active',$18, now() - make_interval(hours => $19)) RETURNING id`,
        [ids[l.seller], product.id, l.category, l.specs.brand, l.specs.model, buildTitle(l.category, specs), specs, l.condition, l.defects ?? "", l.accessories, l.description,
         l.price, config.CURRENCY, l.qty, seller.city, l.delivery, l.fee, l.ai ? "ai" : "manual", n * 7],
      );
      return row.id as string;
    });
    const views = [...PHOTO_VIEWS[l.category].map((v) => v.view), ...(l.defects ? ["damage"] : [])];
    for (const [pos, view] of views.entries()) {
      const img = await processPhoto(await devicePhoto(l.category, view === "damage" ? "back" : view, l.color, `Sample photo · ${view}`));
      const mediaId = crypto.randomUUID();
      await storage.put(`photos/${mediaId}/full.webp`, img.full);
      await storage.put(`photos/${mediaId}/thumb.webp`, img.thumb);
      await tx(SYSTEM, (db) =>
        db.query(
          `INSERT INTO media (id, owner_id, listing_id, kind, view, storage_key, is_public, width, height, bytes, sha256, blur_score, is_blurry, position)
           VALUES ($1, $2, $3, 'photo', $4, $5, true, $6, $7, $8, $9, $10, false, $11)`,
          [mediaId, ids[l.seller], id, view, `photos/${mediaId}`, img.width, img.height, img.full.length, sha256(img.full), img.blurScore, pos],
        ),
      );
    }
    listingIds.push(id);
    console.log(`listing: ${buildTitle(l.category, specs)}`);
  }

  // An authorized buyer offer (bid) on the iPhone 13 128 GB, so "Sell now" can be demonstrated.
  const product = await tx(SYSTEM, (db) => one(db, "SELECT product_id FROM listings WHERE id = $1", [listingIds[0]]));
  const provider = new SandboxPaymentProvider();
  const offer = await tx(SYSTEM, async (db) => {
    const pay = await one(db, "INSERT INTO payments (provider, payer_id, purpose, capture_method, amount_cents, currency) VALUES ('sandbox', $1, 'offer', 'manual', $2, $3) RETURNING id", [ids.omar, 2 * 150000 + 2500, config.CURRENCY]);
    const o = await one(
      db,
      `INSERT INTO offers (buyer_id, product_id, min_condition, quantity, unit_price_cents, currency, delivery_mode, city, max_delivery_fee_cents, payment_id, expires_at)
       VALUES ($1, $2, 'good', 2, 150000, $3, 'either', 'الرياض', 2500, $4, now() + interval '3 days') RETURNING id`,
      [ids.omar, product.product_id, config.CURRENCY, pay.id],
    );
    return { offerId: o.id, paymentId: pay.id };
  });
  const session = await provider.createCheckout({ paymentId: offer.paymentId, amountCents: 2 * 150000 + 2500, currency: config.CURRENCY, captureMethod: "manual", description: "Offer for Apple iPhone 13", returnUrl: "/offers", expiresAt: new Date(Date.now() + 3_600_000) });
  await tx(SYSTEM, (db) => db.query("UPDATE payments SET provider_ref = $2, checkout_url = $3 WHERE id = $1", [offer.paymentId, session.ref, session.checkoutUrl]));
  await sandboxPageAction(session.ref, "approve");
  console.log("offer: عمر offers 1,500 SAR each for 2 × iPhone 13 128 GB (authorized)");

  // Sample About screenshots for trying the AI-assisted listing flow.
  const dir = path.resolve(process.env.SEED_OUT_DIR ?? "../seed");
  await mkdir(dir, { recursive: true }).catch(() => {});
  await saveSample(
    path.join(dir, "sample-about-iphone.png"),
    await aboutScreenshot([["Name", "Omar's iPhone"], ["iOS Version", "17.5.1"], ["Model Name", "iPhone 12"], ["Model Number", "MGJ93LL/A"], ["Serial Number", "F17DK3LNP0Q2"], ["Capacity", "64 GB"], ["IMEI", "35 407115 018921 4"]], false, "About"),
  );
  await saveSample(
    path.join(dir, "sample-about-iphone-ar.png"),
    await aboutScreenshot([["الاسم", "هاتف عمر"], ["اسم الطراز", "iPhone 12"], ["السعة", "64 GB"], ["الرقم التسلسلي", "F17DK3LNP0Q2"], ["IMEI", "35 407115 018921 4"]], true, "حول"),
  );
  await saveSample(
    path.join(dir, "sample-about-windows.png"),
    await aboutScreenshot([["Device name", "DESKTOP-K7Q2M9"], ["Processor", "Intel(R) Core(TM) i7-1165G7"], ["Installed RAM", "16.0 GB"], ["Device ID", "4F1C2A9E-77B1-4C1E"], ["Product ID", "00330-80000-00000-AA123"], ["System type", "64-bit operating system"]], false, "Device specifications"),
  );

  await tx(SYSTEM, (db) => db.query("INSERT INTO settings (key, value) VALUES ('seeded', $1)", [{ at: new Date().toISOString() }]));
  console.log("\nDemo accounts (development OTP codes are shown on the sign-in screen):");
  for (const u of USERS) console.log(`  ${u.name.padEnd(18)} ${u.phone}${u.staff ? "  (admin: set up the authenticator in Account)" : ""}`);
  console.log(`\nSample About screenshots: ${dir}`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
