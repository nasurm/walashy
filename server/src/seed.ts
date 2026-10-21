/**
 * Sample data for local development and demos. Versioned and additive: each version only adds what
 * is missing, so it is safe to run again and it never wipes data people created by hand.
 *   v1: demo users, a few listings, one authorized buyer offer, sample About screenshots.
 *   v2: phones-only catalog (laptops paused), ~40 phones across shops and private sellers, the same
 *       model from several sellers, new (retail) prices.
 *   v3: current models (iPhone 17/Air/18 Pro, Galaxy S25/S26, Z Fold7) with the maker's colours and warranties;
 *       new prices come from device-library/devices.json.
 *   v4: the direct marketplace (migration 017 starts the data over): open deals with price proposals,
 *       completed deals with bills of sale and two-way reviews, WhatsApp and call contact for some
 *       sellers, listing views, and a saved search.
 * Never run against production.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { storage } from "./adapters/storage/index.js";
import { config } from "./config.js";
import { encrypt, lookupHash, sha256 } from "./lib/crypto.js";
import { SYSTEM, one, pool, tx } from "./lib/db.js";
import { processPhoto } from "./lib/images.js";
import { normalizePhone } from "./lib/phone.js";
import { PHOTO_VIEWS, buildTitle, productSlug, storageGb, type Specs } from "./modules/listing-rules.js";
import { syncCatalog } from "./lib/taxonomy.js";
import { deviceImages, libraryPriceCents, syncLibraryPrices, viewOfImage } from "./lib/device-library.js";

if (config.NODE_ENV === "production") {
  console.error("Refusing to seed a production database.");
  process.exit(1);
}

const SEED_VERSION = 4;
// --refresh-photos: redo the seeded listings' photos (picks up pictures added to device-library/images).
const refreshPhotos = process.argv.includes("--refresh-photos");

// Demo numbers use the reserved-looking +966 50 000 xxxx range. In development no SMS is sent:
// the code is shown on the sign-in screen.
const USERS = [
  { key: "admin", phone: config.ADMIN_PHONE ?? "+966500009999", name: "Walashy Admin", city: "الرياض", staff: "admin", seller: "unverified", locale: "ar" },
  // Shops: many phones, several brands, stock in quantity.
  { key: "nile", phone: "+966500001001", name: "متجر الجوالات", city: "الرياض", staff: null, seller: "verified", locale: "ar" },
  { key: "jawal", phone: "+966500001004", name: "جوال بلس", city: "جدة", staff: null, seller: "verified", locale: "ar" },
  { key: "techhub", phone: "+966500001003", name: "ركن التقنية", city: "الدمام", staff: null, seller: "verified", locale: "ar" },
  // Private sellers: one or two phones each.
  { key: "sara", phone: "+966500001002", name: "سارة", city: "جدة", staff: null, seller: "unverified", locale: "ar" },
  { key: "khalid", phone: "+966500001005", name: "خالد", city: "الرياض", staff: null, seller: "verified", locale: "ar" },
  { key: "noura", phone: "+966500001006", name: "نورة", city: "مكة", staff: null, seller: "unverified", locale: "ar" },
  { key: "fahad", phone: "+966500001007", name: "فهد", city: "المدينة المنورة", staff: null, seller: "unverified", locale: "ar" },
  // Buyers.
  { key: "omar", phone: "+966500002001", name: "عمر", city: "الرياض", staff: null, seller: "unverified", locale: "ar" },
  { key: "reem", phone: "+966500002002", name: "ريم", city: "الرياض", staff: null, seller: "unverified", locale: "ar" },
  { key: "majed", phone: "+966500002003", name: "ماجد", city: "الخبر", staff: null, seller: "unverified", locale: "ar" },
  { key: "abdullah", phone: "+966500002004", name: "عبدالله", city: "جدة", staff: null, seller: "unverified", locale: "en" },
] as const;
type UserKey = (typeof USERS)[number]["key"];

/** How a phone looks in the generated photos. */
type Look = {
  camera: "ip2" | "ip3" | "ip1" | "galaxy" | "galaxyA" | "pixel" | "square" | "circle" | "flip" | "fold";
  front: "island" | "notch" | "hole" | "home";
};
const LOOKS: Record<string, Look> = {
  "iPhone 16 Pro Max": { camera: "ip3", front: "island" },
  "iPhone 16 Pro": { camera: "ip3", front: "island" },
  "iPhone 16": { camera: "ip2", front: "island" },
  "iPhone 15 Pro Max": { camera: "ip3", front: "island" },
  "iPhone 15 Pro": { camera: "ip3", front: "island" },
  "iPhone 15": { camera: "ip2", front: "island" },
  "iPhone 14 Pro": { camera: "ip3", front: "island" },
  "iPhone 14": { camera: "ip2", front: "notch" },
  "iPhone 13": { camera: "ip2", front: "notch" },
  "iPhone 12": { camera: "ip2", front: "notch" },
  "iPhone 11": { camera: "ip2", front: "notch" },
  "iPhone SE (2022)": { camera: "ip1", front: "home" },
  "Galaxy Z Flip5": { camera: "flip", front: "hole" },
  "Galaxy Z Fold5": { camera: "fold", front: "hole" },
  "Galaxy A55": { camera: "galaxyA", front: "hole" },
  "Galaxy A35": { camera: "galaxyA", front: "hole" },
  "Pixel 8 Pro": { camera: "pixel", front: "hole" },
  "Pixel 8": { camera: "pixel", front: "hole" },
  "Pixel 7a": { camera: "pixel", front: "hole" },
  "Pixel 7": { camera: "pixel", front: "hole" },
  "P60 Pro": { camera: "circle", front: "hole" },
  "nova 12": { camera: "circle", front: "hole" },
  "OnePlus 12": { camera: "circle", front: "hole" },
  "Magic6 Pro": { camera: "circle", front: "hole" },
  "iPhone 18 Pro Max": { camera: "ip3", front: "island" },
  "iPhone 18 Pro": { camera: "ip3", front: "island" },
  "iPhone 17 Pro Max": { camera: "ip3", front: "island" },
  "iPhone 17 Pro": { camera: "ip3", front: "island" },
  "iPhone Air": { camera: "ip1", front: "island" },
  "iPhone 17": { camera: "ip2", front: "island" },
  "iPhone 17e": { camera: "ip1", front: "notch" },
  "Galaxy Z Fold7": { camera: "fold", front: "hole" },
};
const lookFor = (brand: string, model: string): Look =>
  LOOKS[model] ?? (brand === "Samsung" ? { camera: "galaxy", front: "hole" } : brand === "Xiaomi" || brand === "OnePlus" ? { camera: "square", front: "hole" } : { camera: "ip2", front: "notch" });

type L = {
  seller: UserKey;
  brand: string;
  model: string;
  storage: string;
  extra?: Record<string, string>;
  condition: "new" | "like_new" | "good" | "fair" | "for_parts";
  defects?: string;
  accessories: string[];
  description?: string;
  price: number; // SAR
  qty: number;
  delivery: boolean;
  fee: number; // SAR
  days?: number;
  color: string;
  ai?: boolean;
  soldOut?: boolean;
  /** months: the shop's own warranty; untilDays: the maker's warranty still running for this many days. */
  warranty?: { months: number; untilDays?: number };
};

const BOX = "العلبة الأصلية";
const CABLE = "الكابل";
const CHARGER = "الشاحن";
const CASE = "كفر";

// Prices in SAR (converted to halalas on insert). The first four match the v1 seed and are kept.
const LISTINGS: L[] = [
  // ---- v1 phones (kept) ----
  { seller: "nile", brand: "Apple", model: "iPhone 13", storage: "128 GB", extra: { color: "Blue", os_version: "17.5.1", battery_health: "89%" }, condition: "like_new", accessories: [BOX, CABLE], description: "استخدام نظيف مع كفر وحماية شاشة من أول يوم. ضمان فحص ٧ أيام.", price: 1599, qty: 14, delivery: true, fee: 25, color: "#2b4c7e", ai: true },
  { seller: "nile", brand: "Apple", model: "iPhone 13", storage: "256 GB", extra: { color: "(PRODUCT)RED", os_version: "17.4" }, condition: "good", defects: "خدوش خفيفة على الإطار.", accessories: [CABLE], price: 1749, qty: 3, delivery: true, fee: 25, color: "#7a2b3c" },
  { seller: "sara", brand: "Samsung", model: "Galaxy S21", storage: "128 GB", extra: { color: "Phantom Gray", model_number: "SM-G991B", ram: "8 GB", os_version: "Android 14" }, condition: "fair", defects: "شرخ صغير في الزاوية السفلية للزجاج الخلفي. الشاشة سليمة تماماً.", accessories: [CHARGER], description: "البطارية ممتازة، الجهاز نظيف.", price: 899, qty: 1, delivery: false, fee: 0, color: "#3c3c46" },
  { seller: "sara", brand: "Google", model: "Pixel 7", storage: "128 GB", extra: { color: "Snow" }, condition: "good", accessories: [BOX, CHARGER, CABLE], price: 1099, qty: 1, delivery: true, fee: 20, color: "#e4e0d6" },

  // ---- متجر الجوالات (Riyadh): iPhone specialist, bulk stock ----
  { seller: "nile", brand: "Apple", model: "iPhone 16 Pro Max", storage: "256 GB", extra: { battery_health: "100%", color: "Desert Titanium" }, condition: "like_new", accessories: [BOX, CABLE], description: "مستخدم أسبوعين فقط، تم الاستبدال بلون آخر. ضمان أبل ساري.", price: 4699, qty: 2, delivery: true, fee: 0, color: "#bfa48f", ai: true },
  { seller: "nile", brand: "Apple", model: "iPhone 16 Pro", storage: "128 GB", extra: { color: "Natural Titanium" }, condition: "new", accessories: [BOX, CABLE], description: "جديد بالكرتونة، مختوم. فاتورة ضريبية.", price: 4399, qty: 3, delivery: true, fee: 0, color: "#c2bcb2" },
  { seller: "nile", brand: "Apple", model: "iPhone 15 Pro", storage: "256 GB", extra: { battery_health: "91%", color: "Natural Titanium" }, condition: "good", defects: "آثار استخدام خفيفة على الحواف.", accessories: [CABLE], price: 3299, qty: 4, delivery: true, fee: 25, color: "#a9a49b", ai: true },
  { seller: "nile", brand: "Apple", model: "iPhone 14", storage: "128 GB", extra: { color: "Midnight", battery_health: "86%" }, condition: "good", accessories: [CABLE], description: "أجهزة مفحوصة بالكامل، البطارية فوق ٨٥٪.", price: 1899, qty: 6, delivery: true, fee: 25, color: "#2e3239" },
  { seller: "nile", brand: "Apple", model: "iPhone 12", storage: "64 GB", extra: { color: "White", battery_health: "81%" }, condition: "fair", defects: "خدش واضح على الشاشة لا يؤثر على اللمس.", accessories: [], price: 1099, qty: 2, delivery: true, fee: 25, color: "#e9e9eb" },
  { seller: "nile", brand: "Apple", model: "iPhone 11", storage: "128 GB", extra: { color: "Purple", battery_health: "84%" }, condition: "good", accessories: [CABLE], description: "سعر خاص عند شراء ٣ قطع أو أكثر.", price: 949, qty: 5, delivery: true, fee: 25, color: "#c9b8de" },
  { seller: "nile", brand: "Apple", model: "iPhone SE (2022)", storage: "64 GB", extra: { color: "(PRODUCT)RED", battery_health: "95%" }, condition: "like_new", accessories: [BOX], price: 899, qty: 3, delivery: true, fee: 25, color: "#9e1b2c" },

  // ---- جوال بلس (Jeddah): Samsung first, also some iPhone and Xiaomi ----
  { seller: "jawal", brand: "Samsung", model: "Galaxy S24 Ultra", storage: "256 GB", extra: { ram: "12 GB", color: "Titanium Gray" }, condition: "like_new", accessories: [BOX, CABLE, "القلم"], description: "مع القلم الأصلي، بدون أي خدوش.", price: 3899, qty: 3, delivery: true, fee: 30, color: "#8b8a86", ai: true },
  { seller: "jawal", brand: "Samsung", model: "Galaxy S24", storage: "256 GB", extra: { ram: "8 GB", color: "Cobalt Violet" }, condition: "good", accessories: [CABLE], price: 2499, qty: 2, delivery: true, fee: 30, color: "#5b4e7a" },
  { seller: "jawal", brand: "Samsung", model: "Galaxy S23 Ultra", storage: "256 GB", extra: { ram: "12 GB", color: "Green" }, condition: "good", defects: "خدش صغير قرب الكاميرا.", accessories: [CABLE], price: 2899, qty: 2, delivery: true, fee: 30, color: "#3f4f43" },
  { seller: "jawal", brand: "Samsung", model: "Galaxy S23", storage: "128 GB", extra: { color: "Cream" }, condition: "like_new", accessories: [BOX, CABLE], price: 1999, qty: 4, delivery: true, fee: 30, color: "#ece5d6" },
  { seller: "jawal", brand: "Samsung", model: "Galaxy A55", storage: "128 GB", extra: { color: "Awesome Navy" }, condition: "new", accessories: [BOX, CABLE], description: "جديد مختوم، ضمان الوكيل سنتين. خصم للكميات.", price: 1399, qty: 10, delivery: true, fee: 0, color: "#2c3550" },
  { seller: "jawal", brand: "Samsung", model: "Galaxy A35", storage: "128 GB", extra: { color: "Awesome Iceblue" }, condition: "like_new", accessories: [BOX], price: 949, qty: 6, delivery: true, fee: 0, color: "#c4d8e6" },
  { seller: "jawal", brand: "Samsung", model: "Galaxy Z Flip5", storage: "256 GB", extra: { color: "Mint" }, condition: "good", accessories: [BOX, CABLE], price: 2199, qty: 1, delivery: true, fee: 30, color: "#cfe5d6" },
  { seller: "jawal", brand: "Samsung", model: "Galaxy Z Fold5", storage: "256 GB", extra: { color: "Icy Blue" }, condition: "fair", defects: "أثر خفيف على خط الطي الداخلي، لا يظهر والشاشة تعمل.", accessories: [BOX], price: 3499, qty: 1, delivery: true, fee: 30, color: "#b7c7d6" },
  { seller: "jawal", brand: "Apple", model: "iPhone 15", storage: "128 GB", extra: { battery_health: "96%", color: "Pink" }, condition: "like_new", accessories: [BOX, CABLE], price: 2799, qty: 3, delivery: true, fee: 30, color: "#f0cfd3" },
  { seller: "jawal", brand: "Apple", model: "iPhone 16", storage: "128 GB", extra: { color: "Ultramarine" }, condition: "like_new", accessories: [BOX, CABLE], price: 3299, qty: 1, delivery: true, fee: 30, color: "#5b6fd6", soldOut: true },
  { seller: "jawal", brand: "Xiaomi", model: "Redmi Note 13 Pro", storage: "256 GB", extra: { ram: "8 GB", color: "Aurora Purple" }, condition: "new", accessories: [BOX, CHARGER], price: 1099, qty: 8, delivery: true, fee: 0, color: "#8b78b8" },

  // ---- ركن التقنية (Dammam): Android and refurbished ----
  { seller: "techhub", brand: "Google", model: "Pixel 8 Pro", storage: "128 GB", extra: { color: "Bay" }, condition: "like_new", accessories: [BOX, CABLE], description: "نسخة أمريكية، يدعم الشبكات السعودية.", price: 2699, qty: 2, delivery: true, fee: 0, color: "#8fb6d9", ai: true },
  { seller: "techhub", brand: "Google", model: "Pixel 8", storage: "128 GB", extra: { color: "Hazel" }, condition: "good", accessories: [CABLE], price: 1799, qty: 3, delivery: true, fee: 0, color: "#8e9285" },
  { seller: "techhub", brand: "Google", model: "Pixel 7a", storage: "128 GB", extra: { color: "Sea" }, condition: "good", accessories: [CABLE], price: 1099, qty: 4, delivery: true, fee: 0, color: "#a9c4d6" },
  { seller: "techhub", brand: "OnePlus", model: "OnePlus 12", storage: "256 GB", extra: { ram: "12 GB", color: "Flowy Emerald" }, condition: "like_new", accessories: [BOX, CHARGER], price: 2599, qty: 2, delivery: true, fee: 0, color: "#2f5e4e" },
  { seller: "techhub", brand: "OnePlus", model: "OnePlus 11", storage: "256 GB", extra: { ram: "16 GB", color: "Titan Black" }, condition: "good", accessories: [CHARGER], price: 1699, qty: 1, delivery: true, fee: 0, color: "#2a2b2e" },
  { seller: "techhub", brand: "Xiaomi", model: "Xiaomi 14", storage: "512 GB", extra: { ram: "12 GB", color: "Jade Green" }, condition: "like_new", accessories: [BOX, CHARGER], price: 2499, qty: 2, delivery: true, fee: 0, color: "#6c8f7e" },
  { seller: "techhub", brand: "Xiaomi", model: "Xiaomi 13T Pro", storage: "512 GB", extra: { ram: "12 GB", color: "Alpine Blue" }, condition: "good", accessories: [CHARGER], price: 1799, qty: 2, delivery: true, fee: 0, color: "#5d7fa3" },
  { seller: "techhub", brand: "Honor", model: "Magic6 Pro", storage: "512 GB", extra: { ram: "12 GB", color: "Epi Green" }, condition: "like_new", accessories: [BOX, CHARGER], price: 3199, qty: 1, delivery: true, fee: 0, color: "#6b8a6f" },
  { seller: "techhub", brand: "Apple", model: "iPhone 13", storage: "128 GB", extra: { color: "Green", battery_health: "83%" }, condition: "good", accessories: [CABLE], description: "مجدد ومفحوص، ضمان المتجر ٣ أشهر.", price: 1499, qty: 5, delivery: true, fee: 0, color: "#394c3f" },
  { seller: "techhub", brand: "Samsung", model: "Galaxy S23", storage: "128 GB", extra: { color: "Phantom Black" }, condition: "good", accessories: [CABLE], price: 1799, qty: 2, delivery: true, fee: 0, color: "#2b2b2e" },

  // ---- Private sellers ----
  { seller: "khalid", brand: "Apple", model: "iPhone 15 Pro Max", storage: "256 GB", extra: { battery_health: "91%", color: "Black Titanium" }, condition: "good", defects: "آثار خفيفة على الإطار من الكفر.", accessories: [BOX, CABLE], description: "الجهاز شخصي، أبيعه لأني اشتريت الجديد. الاستلام في حي الملقا.", price: 3799, qty: 1, delivery: false, fee: 0, color: "#3b3a38" },
  { seller: "khalid", brand: "Apple", model: "iPhone 14 Pro", storage: "128 GB", extra: { battery_health: "88%", color: "Deep Purple" }, condition: "like_new", accessories: [BOX], price: 2799, qty: 1, delivery: true, fee: 25, color: "#4a3f55" },
  { seller: "noura", brand: "Apple", model: "iPhone 13", storage: "128 GB", extra: { battery_health: "90%", color: "Pink" }, condition: "like_new", accessories: [BOX, CABLE, CASE], description: "استخدام بنت، نظيف جداً ومعه كفرين.", price: 1550, qty: 1, delivery: true, fee: 20, color: "#f3d6d8" },
  { seller: "noura", brand: "Huawei", model: "P60 Pro", storage: "256 GB", extra: { ram: "8 GB", color: "Rococo Pearl" }, condition: "good", accessories: [BOX, CHARGER], price: 1999, qty: 1, delivery: false, fee: 0, color: "#ece6dc" },
  { seller: "fahad", brand: "Samsung", model: "Galaxy S24 Ultra", storage: "256 GB", extra: { ram: "12 GB", color: "Titanium Violet" }, condition: "good", accessories: [CABLE], price: 3599, qty: 1, delivery: true, fee: 30, color: "#4d4559" },
  { seller: "fahad", brand: "Apple", model: "iPhone 12", storage: "64 GB", extra: { color: "Blue" }, condition: "for_parts", defects: "الشاشة مكسورة واللمس لا يعمل. اللوحة الأم سليمة والجهاز يشتغل.", accessories: [], description: "مناسب للمحلات أو لقطع الغيار.", price: 399, qty: 1, delivery: true, fee: 20, color: "#1f3b5c" },
  { seller: "fahad", brand: "Huawei", model: "nova 12", storage: "256 GB", extra: { color: "Black" }, condition: "like_new", accessories: [BOX, CHARGER], price: 1199, qty: 1, delivery: true, fee: 20, color: "#1c1d20" },
  // ---- v3: current models (2025–2026), with the maker's colours and warranties ----
  { seller: "nile", brand: "Apple", model: "iPhone 18 Pro Max", storage: "256 GB", extra: { color: "Burgundy" }, condition: "new", accessories: [BOX, CABLE], description: "جديد مختوم، نسخة سعودية بفاتورة ضريبية.", price: 5899, qty: 4, delivery: true, fee: 0, color: "#5e2330", warranty: { months: 0, untilDays: 365 } },
  { seller: "nile", brand: "Apple", model: "iPhone 18 Pro", storage: "256 GB", extra: { color: "Glacier", battery_health: "100%" }, condition: "like_new", accessories: [BOX, CABLE], description: "مفتوح للتجربة فقط، ضمان أبل سنة كاملة.", price: 5199, qty: 2, delivery: true, fee: 0, color: "#d5e0e6", warranty: { months: 0, untilDays: 350 } },
  { seller: "nile", brand: "Apple", model: "iPhone 17 Pro Max", storage: "256 GB", extra: { color: "Cosmic Orange", battery_health: "97%" }, condition: "like_new", accessories: [BOX, CABLE], price: 4799, qty: 3, delivery: true, fee: 25, color: "#d7743a", warranty: { months: 0, untilDays: 160 } },
  { seller: "nile", brand: "Apple", model: "iPhone 17 Pro", storage: "256 GB", extra: { color: "Deep Blue", battery_health: "95%" }, condition: "good", accessories: [CABLE], price: 4199, qty: 2, delivery: true, fee: 25, color: "#3a4a63", warranty: { months: 3 } },
  { seller: "nile", brand: "Apple", model: "iPhone Air", storage: "256 GB", extra: { color: "Sky Blue", battery_health: "98%" }, condition: "like_new", accessories: [BOX], price: 3999, qty: 2, delivery: true, fee: 25, color: "#cfe0ea", warranty: { months: 0, untilDays: 200 } },
  { seller: "nile", brand: "Apple", model: "iPhone 17", storage: "256 GB", extra: { color: "Sage", battery_health: "99%" }, condition: "like_new", accessories: [BOX, CABLE], price: 3599, qty: 5, delivery: true, fee: 25, color: "#bfcbb3" },
  { seller: "jawal", brand: "Apple", model: "iPhone 17", storage: "256 GB", extra: { color: "Lavender" }, condition: "new", accessories: [BOX, CABLE], description: "جديد بالكرتونة.", price: 3999, qty: 6, delivery: true, fee: 30, color: "#d9cde6", warranty: { months: 0, untilDays: 365 } },
  { seller: "jawal", brand: "Apple", model: "iPhone 17e", storage: "256 GB", extra: { color: "White" }, condition: "new", accessories: [BOX, CABLE], price: 3049, qty: 8, delivery: true, fee: 0, color: "#f2f2f0", warranty: { months: 0, untilDays: 365 } },
  { seller: "jawal", brand: "Samsung", model: "Galaxy S26 Ultra", storage: "256 GB", extra: { ram: "12 GB", color: "Cobalt Violet" }, condition: "new", accessories: [BOX, CABLE, "القلم"], description: "جديد مختوم، ضمان الوكيل سنتين.", price: 4699, qty: 5, delivery: true, fee: 0, color: "#4d4a6e", warranty: { months: 0, untilDays: 730 } },
  { seller: "jawal", brand: "Samsung", model: "Galaxy S26", storage: "256 GB", extra: { ram: "12 GB", color: "Sky Blue" }, condition: "like_new", accessories: [BOX, CABLE], price: 2899, qty: 3, delivery: true, fee: 30, color: "#bcd3e3", warranty: { months: 0, untilDays: 600 } },
  { seller: "jawal", brand: "Samsung", model: "Galaxy S25 Ultra", storage: "256 GB", extra: { ram: "12 GB", color: "Titanium Silverblue" }, condition: "good", accessories: [CABLE], price: 3299, qty: 2, delivery: true, fee: 30, color: "#a9b6c4", warranty: { months: 6 } },
  { seller: "techhub", brand: "Samsung", model: "Galaxy S25", storage: "256 GB", extra: { ram: "12 GB", color: "Navy" }, condition: "like_new", accessories: [BOX, CHARGER], price: 2399, qty: 2, delivery: true, fee: 0, color: "#2c3550", warranty: { months: 3 } },
  { seller: "techhub", brand: "Samsung", model: "Galaxy Z Fold7", storage: "256 GB", extra: { ram: "12 GB", color: "Silver Shadow" }, condition: "like_new", accessories: [BOX], description: "شاشة الطي سليمة بدون أي أثر.", price: 5799, qty: 1, delivery: true, fee: 0, color: "#c8cacd", warranty: { months: 6 } },
  { seller: "khalid", brand: "Apple", model: "iPhone 17 Pro Max", storage: "256 GB", extra: { color: "Silver", battery_health: "96%" }, condition: "like_new", accessories: [BOX, CABLE], description: "استخدام شهرين مع كفر وحماية.", price: 4599, qty: 1, delivery: false, fee: 0, color: "#e3e4e6", warranty: { months: 0, untilDays: 300 } },
  { seller: "sara", brand: "Samsung", model: "Galaxy S26", storage: "256 GB", extra: { color: "White" }, condition: "good", accessories: [CABLE], price: 2649, qty: 1, delivery: true, fee: 20, color: "#eeeeec" },
];

// Deals in progress: a buyer asked, sometimes proposed a price. [buyer, seller, model, message, proposed price or null]
const OPEN_DEALS: [UserKey, UserKey, string, string, number | null][] = [
  ["omar", "nile", "iPhone 13", "السلام عليكم، هل الجهاز متوفر؟ وكم نسبة البطارية؟", 1500],
  ["majed", "nile", "iPhone 13", "أبغى ١٠ أجهزة للمكتب، هل فيه سعر للكمية؟", null],
  ["reem", "jawal", "Galaxy Z Flip5", "هل الشاشة الداخلية فيها أي خط؟", 1900],
  ["abdullah", "techhub", "Pixel 8 Pro", "Hi, is it still available? Can I pick it up today?", null],
  ["omar", "khalid", "iPhone 14 Pro", "أقدر أشوفه بكرة بعد العصر؟", 2600],
];

// Completed deals (both sides confirmed) with the buyer's review, so sellers carry real ratings.
// [seller, buyer, listing model, rating, review]
const REVIEWS: [UserKey, UserKey, string, number, string][] = [
  ["nile", "omar", "iPhone 14", 5, "الجهاز مطابق للوصف تماماً، والتوصيل خلال يومين."],
  ["nile", "reem", "iPhone 11", 5, "تعامل راقي وسرعة في الرد."],
  ["nile", "majed", "iPhone 13", 4, "ممتاز، البطارية أقل بقليل من المذكور لكن الجهاز نظيف."],
  ["nile", "abdullah", "iPhone SE (2022)", 5, "Exactly as described, fast delivery to Jeddah."],
  ["jawal", "reem", "Galaxy S23", 5, "الجهاز كأنه جديد، أنصح بالتعامل معهم."],
  ["jawal", "omar", "Galaxy A35", 4, "جيد جداً، تأخر الشحن يوم واحد."],
  ["jawal", "majed", "Galaxy A55", 5, "اشتريت ٥ أجهزة للمكتب وكلها مختومة."],
  ["techhub", "abdullah", "Pixel 7a", 5, "Well tested and packed carefully."],
  ["techhub", "omar", "Pixel 8", 5, "سعر ممتاز مقارنة بالسوق."],
  ["techhub", "reem", "OnePlus 11", 4, "الجهاز ممتاز، العلبة غير أصلية."],
  ["khalid", "omar", "iPhone 14 Pro", 5, "شخص أمين والجهاز نظيف جداً."],
];

// ---------------------------------------------------------------------------
// Generated studio photos
// ---------------------------------------------------------------------------
/** Lightens (amount > 0) or darkens (amount < 0) a #rrggbb colour. */
function shade(hex: string, amount: number) {
  const n = parseInt(hex.slice(1), 16);
  const ch = (v: number) => Math.round(Math.min(255, Math.max(0, amount >= 0 ? v + (255 - v) * amount : v * (1 + amount))));
  return `#${[n >> 16, (n >> 8) & 255, n & 255].map((v) => ch(v).toString(16).padStart(2, "0")).join("")}`;
}

const lens = (x: number, y: number, r: number, color: string) =>
  `<circle cx="${x}" cy="${y}" r="${r}" fill="#121318" stroke="${shade(color, -0.35)}" stroke-width="${r * 0.22}"/><circle cx="${x}" cy="${y}" r="${r * 0.45}" fill="#25304a"/><circle cx="${x - r * 0.2}" cy="${y - r * 0.2}" r="${r * 0.13}" fill="#fff" opacity=".55"/>`;

/** Phone drawn centred on (0, 0), 340 × 680. `id` keeps gradient ids unique when two phones share an image. */
function phoneBack(look: Look, color: string, id: string) {
  const mod = shade(color, -0.12);
  const body = `<rect x="-170" y="-340" width="340" height="680" rx="54" fill="url(#body${id})"/><rect x="-170" y="-340" width="340" height="680" rx="54" fill="url(#glare${id})"/>`;
  let cam = "";
  switch (look.camera) {
    case "ip3":
      cam = `<rect x="-152" y="-322" width="164" height="164" rx="40" fill="${mod}" stroke="${shade(color, 0.25)}" stroke-width="3"/>${lens(-112, -282, 30, color)}${lens(-112, -198, 30, color)}${lens(-40, -240, 30, color)}<circle cx="-36" cy="-180" r="9" fill="#f3e9c8"/>`;
      break;
    case "ip2":
      cam = `<rect x="-152" y="-322" width="140" height="140" rx="36" fill="${mod}" stroke="${shade(color, 0.25)}" stroke-width="3"/>${lens(-116, -286, 28, color)}${lens(-48, -218, 28, color)}<circle cx="-46" cy="-286" r="8" fill="#f3e9c8"/>`;
      break;
    case "ip1":
      cam = `${lens(-128, -298, 20, color)}<circle cx="-92" cy="-298" r="7" fill="#f3e9c8"/>`;
      break;
    case "galaxy":
      cam = `${lens(-118, -290, 26, color)}${lens(-118, -218, 26, color)}${lens(-118, -146, 26, color)}<circle cx="-66" cy="-290" r="7" fill="#f3e9c8"/>`;
      break;
    case "galaxyA":
      cam = `<rect x="-148" y="-322" width="62" height="200" rx="31" fill="${mod}"/>${lens(-117, -290, 22, color)}${lens(-117, -222, 22, color)}${lens(-117, -154, 22, color)}`;
      break;
    case "pixel":
      cam = `<rect x="-170" y="-262" width="340" height="78" fill="${shade(color, -0.5)}"/><rect x="-128" y="-250" width="170" height="54" rx="27" fill="#0d0e12"/>${lens(-98, -223, 20, "#222")}${lens(-46, -223, 20, "#222")}${lens(6, -223, 14, "#222")}`;
      break;
    case "square":
      cam = `<rect x="-152" y="-322" width="176" height="176" rx="34" fill="${shade(color, -0.4)}"/>${lens(-108, -278, 30, color)}${lens(-24, -278, 30, color)}${lens(-108, -194, 30, color)}${lens(-24, -194, 22, color)}`;
      break;
    case "circle":
      cam = `<circle cx="0" cy="-212" r="98" fill="${shade(color, -0.45)}" stroke="${shade(color, 0.3)}" stroke-width="6"/>${lens(-38, -246, 26, color)}${lens(38, -246, 26, color)}${lens(-38, -176, 26, color)}${lens(38, -176, 20, color)}`;
      break;
    case "flip":
      cam = `<rect x="-150" y="-320" width="300" height="250" rx="34" fill="#0c0d10"/>${lens(-104, -276, 24, "#222")}${lens(-40, -276, 24, "#222")}<rect x="-170" y="-6" width="340" height="12" fill="${shade(color, -0.3)}"/>`;
      break;
    case "fold":
      cam = `${lens(-118, -290, 24, color)}${lens(-118, -224, 24, color)}${lens(-118, -158, 24, color)}<rect x="-4" y="-340" width="8" height="680" fill="${shade(color, -0.3)}"/>`;
      break;
  }
  return body + cam;
}

function phoneFront(look: Look, color: string, id: string, on: boolean) {
  const screen = on ? `fill="url(#wall${id})"` : `fill="#0b0c0f"`;
  const top = look.front === "home" ? -260 : -326;
  const height = look.front === "home" ? 520 : 652;
  let cut: string;
  if (look.front === "island") cut = `<rect x="-52" y="-310" width="104" height="30" rx="15" fill="#000"/>`;
  else if (look.front === "notch") cut = `<path d="M-78 -326h156v10a22 22 0 0 1 -22 22h-112a22 22 0 0 1 -22 -22z" fill="#000"/>`;
  else if (look.front === "hole") cut = `<circle cx="0" cy="-300" r="12" fill="#000"/>`;
  else cut = `<circle cx="0" cy="300" r="26" fill="none" stroke="${shade(color, -0.3)}" stroke-width="4"/>`;
  const icons = on
    ? Array.from({ length: 16 }, (_, i) => `<rect x="${-118 + (i % 4) * 64}" y="${-210 + Math.floor(i / 4) * 78}" width="44" height="44" rx="12" fill="#ffffff" opacity="${0.55 + (i % 3) * 0.12}"/>`).join("") +
      `<rect x="-130" y="${top + height - 108}" width="260" height="76" rx="26" fill="#ffffff33"/>`
    : "";
  const bodyFill = look.front === "home" ? color : "#15161a";
  return `<rect x="-170" y="-340" width="340" height="680" rx="54" fill="${bodyFill}" stroke="url(#body${id})" stroke-width="10"/><rect x="-156" y="${top}" width="312" height="${height}" rx="${look.front === "home" ? 6 : 42}" ${screen}/>${icons}${cut}<rect x="-156" y="${top}" width="312" height="${height}" rx="42" fill="url(#glare${id})"/>`;
}

function defsFor(id: string, color: string) {
  return `<linearGradient id="body${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${shade(color, 0.32)}"/><stop offset=".55" stop-color="${color}"/><stop offset="1" stop-color="${shade(color, -0.25)}"/></linearGradient>
    <linearGradient id="glare${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".2"/><stop offset=".45" stop-color="#fff" stop-opacity="0"/></linearGradient>
    <linearGradient id="wall${id}" x1="0" y1="0" x2=".6" y2="1"><stop offset="0" stop-color="${shade(color, -0.45)}"/><stop offset=".55" stop-color="${shade(color, -0.05)}"/><stop offset="1" stop-color="${shade(color, 0.45)}"/></linearGradient>`;
}

function deviceSvg(look: Look, view: string, color: string) {
  const W = 1200;
  const H = 900;
  const defs = `<defs>
    <radialGradient id="bgr" cx="50%" cy="30%" r="80%"><stop offset="0" stop-color="#f8f8fa"/><stop offset="1" stop-color="#f5f5f7"/></radialGradient>
    <filter id="soft" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="18"/></filter>
    ${defsFor("a", color)}${defsFor("b", color)}
  </defs>`;
  const shadow = (cx: number, rx: number) => `<ellipse cx="${cx}" cy="805" rx="${rx}" ry="24" fill="#000" opacity=".14" filter="url(#soft)"/>`;
  let scene: string;
  if (view === "front") {
    // Cover shot: back and front together, the way phones are photographed for a shop window.
    scene = `${shadow(500, 150)}${shadow(700, 150)}<g transform="translate(505 455) rotate(-7) scale(.95)">${phoneBack(look, color, "a")}</g><g transform="translate(700 470) rotate(5) scale(.95)">${phoneFront(look, color, "b", true)}</g>`;
  } else if (view === "back" || view === "damage") {
    const crack = view === "damage" ? `<path d="M40 210 l-30 40 l25 20 l-40 60 M5 250 l-45 10" stroke="#fff" stroke-width="3" fill="none" opacity=".75"/>` : "";
    scene = `${shadow(600, 190)}<g transform="translate(600 450)">${phoneBack(look, color, "a")}${crack}</g>`;
  } else if (view === "left" || view === "right") {
    const btn = view === "left" ? -52 : 40;
    scene = `${shadow(600, 70)}<g transform="translate(600 450)"><rect x="-40" y="-340" width="80" height="680" rx="32" fill="url(#bodya)"/><rect x="${btn}" y="-190" width="12" height="70" rx="4" fill="${shade(color, -0.35)}"/><rect x="${btn}" y="-100" width="12" height="110" rx="4" fill="${shade(color, -0.35)}"/></g>`;
  } else {
    scene = `${shadow(600, 190)}<g transform="translate(600 450)">${phoneFront(look, color, "a", view === "screen_on")}</g>`;
  }
  const tag = `<text x="${W - 36}" y="${H - 30}" text-anchor="end" font-family="Arial" font-size="22" letter-spacing="3" fill="#00000030">SAMPLE</text>`;
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${defs}<rect width="${W}" height="${H}" fill="url(#bgr)"/>${scene}${tag}</svg>`);
}

/** Renders a device illustration and adds fine grain so it reads like a real (sharp) photo. */
async function devicePhoto(look: Look, view: string, color: string) {
  const base = await sharp(deviceSvg(look, view, color)).png().toBuffer();
  const grain = await sharp({ create: { width: 1200, height: 900, channels: 4, background: { r: 128, g: 128, b: 128, alpha: 0.07 }, noise: { type: "gaussian", mean: 128, sigma: 28 } } }).png().toBuffer();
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

// ---------------------------------------------------------------------------
// Seeding
// ---------------------------------------------------------------------------
const specsOf = (l: L): Record<string, string> => ({ brand: l.brand, model: l.model, storage: l.storage, ...l.extra });

/** Creates the product row if needed, with its new price. */
async function upsertProduct(brand: string, model: string, gb: number | null) {
  const slug = productSlug("phone", brand, model, gb);
  // The new price comes from the device library (device-library/devices.json); syncLibraryPrices keeps it current.
  return tx(SYSTEM, async (db) => {
    await db.query(
      "INSERT INTO products (category, brand, model, storage_gb, slug, new_price_cents) VALUES ('phone', $1, $2, $3, $4, $5) ON CONFLICT (slug) DO NOTHING",
      [brand, model, gb, slug, libraryPriceCents("phone", brand, model, gb)],
    );
    return (await one(db, "SELECT id FROM products WHERE slug = $1", [slug])).id as string;
  });
}

/** Real photos from device-library/images when there are any for this model and colour, else generated ones. */
async function photosFor(l: L): Promise<{ view: string; data: Buffer }[]> {
  const real = deviceImages("phone", l.brand, l.model, l.extra?.color);
  if (real.length) {
    // Files named after a photo step (front.jpg, back.jpg…) keep that step; the rest fill the steps in order.
    const free = PHOTO_VIEWS.phone.map((v) => v.view).filter((v) => !real.some((f) => viewOfImage(f) === v));
    return Promise.all(real.map(async (f) => ({ view: viewOfImage(f) ?? free.shift() ?? "other", data: await readFile(f) })));
  }
  const look = lookFor(l.brand, l.model);
  const views = [...PHOTO_VIEWS.phone.map((v) => v.view), ...(l.defects ? ["damage"] : [])];
  return Promise.all(views.map(async (view) => ({ view, data: await devicePhoto(look, view, l.color) })));
}

async function renderPhotos(l: L, listingId: string, ownerId: string, existing: { id: string; storage_key: string }[]) {
  // Refreshing replaces the listing's photos, so dropping new pictures into the library shows up on the next run.
  for (const m of existing) {
    await tx(SYSTEM, (db) => db.query("DELETE FROM media WHERE id = $1", [m.id]));
    await storage.delete(m.storage_key);
  }
  for (const [pos, p] of (await photosFor(l)).entries()) {
    const img = await processPhoto(p.data);
    const mediaId = crypto.randomUUID();
    await storage.put(`photos/${mediaId}/full.webp`, img.full);
    await storage.put(`photos/${mediaId}/thumb.webp`, img.thumb);
    await tx(SYSTEM, (db) =>
      db.query(
        `INSERT INTO media (id, owner_id, listing_id, kind, view, storage_key, is_public, width, height, bytes, sha256, blur_score, is_blurry, position)
         VALUES ($1, $2, $3, 'photo', $4, $5, true, $6, $7, $8, $9, $10, false, $11)`,
        [mediaId, ownerId, listingId, p.view, `photos/${mediaId}`, img.width, img.height, img.full.length, sha256(img.full), img.blurScore, pos],
      ),
    );
  }
}

async function seedUsers() {
  const ids = {} as Record<UserKey, string>;
  await tx(SYSTEM, async (db) => {
    for (const u of USERS) {
      const e164 = normalizePhone(u.phone);
      const row = await one(
        db,
        `INSERT INTO users (phone_hash, phone_enc, phone_last4, display_name, city, staff_role, seller_status, locale)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (phone_hash) DO UPDATE SET display_name = EXCLUDED.display_name, city = EXCLUDED.city, seller_status = EXCLUDED.seller_status
         RETURNING id`,
        [lookupHash(e164), encrypt(e164), e164.slice(-4), u.name, u.city, u.staff, u.seller, u.locale],
      );
      ids[u.key] = row.id;
    }
  });
  return ids;
}

async function seedListings(ids: Record<UserKey, string>) {
  // Phones only for now: seeded laptops are paused (kept, not deleted).
  await tx(SYSTEM, (db) => db.query("UPDATE listings SET status = 'paused' WHERE category = 'laptop' AND status = 'active'"));
  const listingByModel = new Map<string, string>();
  for (const [n, l] of LISTINGS.entries()) {
    const raw = specsOf(l);
    const specs: Specs = Object.fromEntries(
      Object.entries(raw).map(([k, v]) => [k, { value: v, source: l.ai && k !== "battery_health" ? "ai" : "seller", confidence: "high", confirmed: true }]),
    ) as Specs;
    const title = buildTitle("phone", specs);
    const gb = storageGb(l.storage);
    const productId = await upsertProduct(l.brand, l.model, gb);
    const seller = USERS.find((u) => u.key === l.seller)!;
    const found = await tx(SYSTEM, (db) => one(db, "SELECT id FROM listings WHERE seller_id = $1 AND title = $2", [ids[l.seller], title]));
    let id: string;
    if (found) {
      id = found.id;
      // The maker's colour name, for seeded phones from before colours were recorded.
      if (l.extra?.color)
        await tx(SYSTEM, (db) =>
          db.query("UPDATE listings SET specs = specs || jsonb_build_object('color', $2::jsonb) WHERE id = $1 AND NOT specs ? 'color'", [
            id, JSON.stringify({ value: l.extra!.color, source: "seller", confidence: "high", confirmed: true }),
          ]),
        );
      if (refreshPhotos) {
        const media = await tx(SYSTEM, (db) => db.query("SELECT id, storage_key FROM media WHERE listing_id = $1 AND kind = 'photo'", [id]));
        await renderPhotos(l, id, ids[l.seller], media.rows);
      }
      console.log(`kept:    ${title}`);
    } else {
      const qty = l.soldOut ? 0 : l.qty;
      id = await tx(SYSTEM, async (db) => {
        const row = await one(
          db,
          `INSERT INTO listings (seller_id, product_id, category, brand, model, title, specs, condition, defects, accessories, description, price_cents, currency,
             quantity_total, quantity_available, city, pickup_available, delivery_available, delivery_fee_cents, delivery_days, status, listing_mode, published_at,
             warranty, warranty_until, warranty_months)
           VALUES ($1,$2,'phone',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,true,$16,$17,$18,$19,$20, now() - make_interval(hours => $21),
             $22, current_date + $23::int, $24) RETURNING id`,
          [ids[l.seller], productId, l.brand, l.model, title, specs, l.condition, l.defects ?? "", l.accessories, l.description ?? "",
           l.price * 100, config.CURRENCY, Math.max(l.qty, 1), qty, seller.city, l.delivery, l.fee * 100, l.days ?? (l.seller === "techhub" ? 2 : 3),
           l.soldOut ? "sold_out" : "active", l.ai ? "ai" : "manual", n * 5 + (n % 3),
           l.warranty?.untilDays ? "manufacturer" : l.warranty?.months ? "seller" : "none", l.warranty?.untilDays ?? null, l.warranty?.untilDays ? null : (l.warranty?.months || null)],
        );
        return row.id as string;
      });
      await renderPhotos(l, id, ids[l.seller], []);
      console.log(`listing: ${title}`);
    }
    listingByModel.set(`${l.seller}:${l.model}`, id);
  }
  return listingByModel;
}

/** Sellers who also take WhatsApp or calls. Everyone else is chat-only. */
const CONTACT: Partial<Record<UserKey, { whatsapp: boolean; calls: boolean }>> = {
  nile: { whatsapp: true, calls: true },
  jawal: { whatsapp: true, calls: false },
  techhub: { whatsapp: true, calls: true },
  khalid: { whatsapp: true, calls: false },
};

const RECEIPT = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const code = () => Array.from({ length: 10 }, () => RECEIPT[Math.floor(Math.random() * RECEIPT.length)]).join("");

async function seedContact(ids: Record<UserKey, string>) {
  await tx(SYSTEM, async (db) => {
    for (const [k, c] of Object.entries(CONTACT)) await db.query("UPDATE users SET contact_whatsapp = $2, contact_calls = $3 WHERE id = $1", [ids[k as UserKey], c!.whatsapp, c!.calls]);
    // Listings go live with a full period ahead, and some people already looked at them.
    await db.query(
      `UPDATE listings SET expires_at = coalesce(published_at, now()) + interval '30 days', view_count = 20 + (abs(hashtext(id::text)) % 180)
       WHERE status IN ('active', 'sold_out') AND expires_at IS NULL`,
    );
    // Two weeks of visits (one per visitor per day, like real tracking), so seller insights have a shape.
    await db.query(
      `INSERT INTO listing_events (listing_id, seller_id, kind, viewer_key, day, created_at)
       SELECT l.id, l.seller_id, 'view', 'seed:' || g.v, (now() - make_interval(days => g.v % 14))::date, now() - make_interval(days => g.v % 14)
       FROM listings l CROSS JOIN LATERAL generate_series(1, 6 + abs(hashtext(l.id::text)) % 30) AS g(v)
       WHERE l.status = 'active'
       ON CONFLICT DO NOTHING`,
    );
  });
}

async function seedOpenDeals(ids: Record<UserKey, string>, listingByModel: Map<string, string>) {
  for (const [i, [buyer, seller, model, text, price]] of OPEN_DEALS.entries()) {
    const listingId = listingByModel.get(`${seller}:${model}`);
    if (!listingId) continue;
    await tx({ kind: "user", userId: ids[buyer] }, async (db) => {
      const c = await one(
        db,
        `INSERT INTO conversations (listing_id, buyer_id, seller_id, created_at, last_message_at) VALUES ($1, $2, $3, now() - make_interval(hours => $4), now() - make_interval(hours => $4))
         ON CONFLICT (listing_id, buyer_id) WHERE deal_status IN ('open', 'agreed', 'reserved') DO NOTHING RETURNING id`,
        [listingId, ids[buyer], ids[seller], 2 + i * 3],
      );
      if (!c) return;
      await db.query("INSERT INTO messages (conversation_id, sender_id, body, created_at) VALUES ($1, $2, $3, now() - make_interval(hours => $4))", [c.id, ids[buyer], text, 2 + i * 3]);
      await tx(SYSTEM, (sys) =>
        sys.query("INSERT INTO listing_events (listing_id, seller_id, actor_id, kind, viewer_key) VALUES ($1, $2, $3, 'chat', $4) ON CONFLICT DO NOTHING", [listingId, ids[seller], ids[buyer], `u:${ids[buyer]}`]),
      );
      if (price)
        await db.query(
          "INSERT INTO messages (conversation_id, sender_id, body, kind, meta, created_at) VALUES ($1, $2, 'proposal', 'proposal', $3, now() - make_interval(hours => $4))",
          [c.id, ids[buyer], { priceCents: price * 100, quantity: 1, status: "open", by: "buyer" }, 1 + i * 3],
        );
    });
  }
  console.log(`open deals: ${OPEN_DEALS.length}`);
}

/** Completed deals (history: they don't touch today's stock), each with a bill of sale and reviews both ways. */
async function seedCompletedDeals(ids: Record<UserKey, string>, listingByModel: Map<string, string>) {
  for (const [i, [seller, buyer, model, rating, body]] of REVIEWS.entries()) {
    const listingId = listingByModel.get(`${seller}:${model}`);
    if (!listingId) continue;
    const exists = await tx(SYSTEM, (db) => one(db, "SELECT 1 FROM conversations WHERE listing_id = $1 AND buyer_id = $2", [listingId, ids[buyer]]));
    if (exists) continue;
    const dealId = await tx(SYSTEM, async (db) => {
      const l = await one(db, "SELECT price_cents FROM listings WHERE id = $1", [listingId]);
      const agreed = Math.round((l.price_cents * (0.94 + (i % 4) * 0.02)) / 1000) * 1000;
      const c = await one(
        db,
        `INSERT INTO conversations (listing_id, buyer_id, seller_id, deal_status, quantity, agreed_price_cents, meetup_place, created_at, last_message_at,
           seller_replied_at, agreed_at, seller_confirmed_at, buyer_confirmed_at, completed_at, receipt_code, checklist)
         VALUES ($1, $2, $3, 'completed', 1, $4, $5, now() - make_interval(days => $6), now() - make_interval(days => $7),
           now() - make_interval(days => $6) + interval '25 minutes', now() - make_interval(days => $6) + interval '3 hours',
           now() - make_interval(days => $7), now() - make_interval(days => $7), now() - make_interval(days => $7), $8, $9) RETURNING id`,
        [listingId, ids[buyer], ids[seller], agreed, "ردهة المجمع التجاري", 30 + i * 4, 28 + i * 4, code(),
         { imei_match: true, accounts_removed: true, screen_touch: true, cameras: true, battery: true, charging: true }],
      );
      return c.id as string;
    });
    // Messages are written by their sender (row-level security), like in the app.
    await tx({ kind: "user", userId: ids[buyer] }, (db) =>
      db.query("INSERT INTO messages (conversation_id, sender_id, body, created_at) VALUES ($1, $2, $3, now() - make_interval(days => $4))", [dealId, ids[buyer], "السلام عليكم، الجهاز متوفر؟", 30 + i * 4]),
    );
    await tx({ kind: "user", userId: ids[seller] }, (db) =>
      db.query("INSERT INTO messages (conversation_id, sender_id, body, created_at) VALUES ($1, $2, $3, now() - make_interval(days => $4) + interval '25 minutes')", [dealId, ids[seller], "وعليكم السلام، نعم متوفر.", 30 + i * 4]),
    );
    await tx({ kind: "user", userId: ids[buyer] }, (db) =>
      db.query("INSERT INTO messages (conversation_id, sender_id, body, kind, created_at) VALUES ($1, $2, 'completed', 'event', now() - make_interval(days => $3))", [dealId, ids[buyer], 28 + i * 4]),
    );
    await tx({ kind: "user", userId: ids[buyer] }, (db) =>
      db.query("INSERT INTO reviews (conversation_id, listing_id, reviewer_id, reviewee_id, reviewer_role, rating, body) VALUES ($1, $2, $3, $4, 'buyer', $5, $6)", [dealId, listingId, ids[buyer], ids[seller], rating, body]),
    );
    await tx({ kind: "user", userId: ids[seller] }, (db) =>
      db.query("INSERT INTO reviews (conversation_id, listing_id, reviewer_id, reviewee_id, reviewer_role, rating, body) VALUES ($1, $2, $3, $4, 'seller', 5, $5)", [dealId, listingId, ids[seller], ids[buyer], "مشترٍ محترم وملتزم بالموعد."]),
    );
  }
  console.log(`completed deals: ${REVIEWS.length}`);
}

async function seedSavedSearch(ids: Record<UserKey, string>) {
  await tx({ kind: "user", userId: ids.reem }, (db) =>
    db.query(
      "INSERT INTO saved_searches (user_id, label, query) SELECT $1, $2, $3 WHERE NOT EXISTS (SELECT 1 FROM saved_searches WHERE user_id = $1)",
      [ids.reem, "ايفون ١٥ برو أقل من ٣٥٠٠", { q: "iphone 15 pro", maxPrice: 350000 }],
    ),
  );
}

async function main() {
  const state = await tx(SYSTEM, (db) => one(db, "SELECT (SELECT value FROM settings WHERE key = 'seeded') AS seeded, (SELECT value FROM settings WHERE key = 'seed_version') AS version"));
  const version = state?.version != null ? Number(state.version) : state?.seeded ? 1 : 0;
  if (version >= SEED_VERSION && !refreshPhotos) {
    console.log(`Already seeded (v${version}). To start over: docker compose down -v && docker compose up -d db && npm run migrate && npm run seed`);
    return;
  }

  const ids = await seedUsers();
  const listingByModel = await seedListings(ids);
  if (version < SEED_VERSION) {
    await seedContact(ids);
    await seedOpenDeals(ids, listingByModel);
    await seedCompletedDeals(ids, listingByModel);
    await seedSavedSearch(ids);
  }

  if (version === 0) {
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
    console.log(`\nSample About screenshots: ${dir}`);
  }

  // Seeded phones join the store catalog as visible tabs, ordered by how many listings each has.
  await syncCatalog();
  await syncLibraryPrices();

  await tx(SYSTEM, async (db) => {
    await db.query("INSERT INTO settings (key, value) VALUES ('seeded', $1) ON CONFLICT (key) DO NOTHING", [{ at: new Date().toISOString() }]);
    await db.query("INSERT INTO settings (key, value) VALUES ('seed_version', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()", [JSON.stringify(SEED_VERSION)]);
  });
  console.log("\nDemo accounts (development OTP codes are shown on the sign-in screen):");
  for (const u of USERS) console.log(`  ${u.name.padEnd(18)} ${u.phone}${u.staff ? "  (admin: set up the authenticator in Account)" : ""}`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
