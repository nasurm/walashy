import type { FastifyInstance } from "fastify";
import { randomInt } from "node:crypto";
import pg from "pg";
import sharp from "sharp";
import { setSandboxDeliverer } from "../src/adapters/payments/sandbox.js";
import { buildApp } from "../src/app.js";
import { totp } from "../src/lib/crypto.js";

export const ORIGIN = "http://localhost:8080";
let app: FastifyInstance | null = null;

/** One app per test file; sandbox webhooks are delivered in-process through the real HTTP route. */
export async function getApp() {
  if (app) return app;
  app = await buildApp();
  await app.ready();
  const a = app;
  setSandboxDeliverer(async (raw, sig) => {
    const r = await a.inject({ method: "POST", url: "/api/webhooks/payments/sandbox", headers: { "content-type": "application/json", "x-sandbox-signature": sig }, payload: raw });
    return r.statusCode === 200;
  });
  return app;
}

/** Owner connection for test setup that the app itself is not allowed to do (e.g. granting staff roles). */
export async function ownerQuery(sql: string, params: unknown[] = []) {
  const c = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await c.connect();
  try {
    return (await c.query(sql, params)).rows;
  } finally {
    await c.end();
  }
}

export type Client = {
  cookie: string;
  ip: string;
  id: string;
  phone: string;
  req: (method: string, url: string, body?: unknown, headers?: Record<string, string>) => Promise<{ status: number; json: any; headers: Record<string, any> }>;
  upload: (url: string, file: Buffer, filename?: string) => Promise<{ status: number; json: any }>;
};

const randIp = () => `10.${randomInt(0, 255)}.${randomInt(0, 255)}.${randomInt(1, 254)}`;
export const randPhone = () => `+1555${String(randomInt(0, 9_999_999)).padStart(7, "0")}`;

export function anon(ip = randIp()) {
  return async (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) => {
    const a = await getApp();
    const r = await a.inject({ method: method as any, url, remoteAddress: ip, headers: { origin: ORIGIN, ...(body ? { "content-type": "application/json" } : {}), ...headers }, payload: body ? JSON.stringify(body) : undefined });
    return { status: r.statusCode, json: safeJson(r.body), headers: r.headers };
  };
}

function safeJson(s: string) {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}

export async function login(phone = randPhone(), opts: { locale?: "en" | "ar" } = {}): Promise<Client> {
  const ip = randIp();
  const call = anon(ip);
  const extra: Record<string, string> = opts.locale ? { "x-locale": opts.locale } : {};
  const sent = await call("POST", "/api/auth/otp/send", { phone }, extra);
  if (sent.status !== 200) throw new Error(`otp send failed: ${JSON.stringify(sent.json)}`);
  const a = await getApp();
  const v = await a.inject({
    method: "POST",
    url: "/api/auth/otp/verify",
    remoteAddress: ip,
    headers: { origin: ORIGIN, "content-type": "application/json", ...extra },
    payload: JSON.stringify({ challengeId: sent.json.challengeId, phone, code: sent.json.devCode }),
  });
  if (v.statusCode !== 200) throw new Error(`otp verify failed: ${v.body}`);
  const setCookie = String(v.headers["set-cookie"]);
  const cookie = setCookie.split(";")[0];
  const req: Client["req"] = async (method, url, body, headers = {}) => {
    const r = await a.inject({
      method: method as any,
      url,
      remoteAddress: ip,
      headers: { origin: ORIGIN, cookie, ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
      payload: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: r.statusCode, json: safeJson(r.body), headers: r.headers };
  };
  const me = await req("GET", "/api/me");
  const upload: Client["upload"] = async (url, file, filename = "photo.jpg") => {
    const boundary = "----walashytest" + randomInt(0, 1e9);
    const payload = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`),
      file,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const r = await a.inject({ method: "POST", url, remoteAddress: ip, headers: { origin: ORIGIN, cookie, "content-type": `multipart/form-data; boundary=${boundary}` }, payload });
    return { status: r.statusCode, json: safeJson(r.body) };
  };
  return { cookie, ip, id: me.json.user.id, phone, req, upload };
}

/** Confirms it's you with a code (dev OTP or logged e-mail), unlocking sign-in and payout changes in this session. */
export async function reauth(req: Client["req"]) {
  const sent = await req("POST", "/api/me/reauth/send", {});
  if (sent.status !== 200) throw new Error(`reauth send failed: ${JSON.stringify(sent.json)}`);
  const v = await req("POST", "/api/me/reauth/verify", { challengeId: sent.json.challengeId, code: sent.json.devCode });
  if (v.status !== 200) throw new Error(`reauth verify failed: ${JSON.stringify(v.json)}`);
}

/** A staff member with MFA completed in this session. */
export async function staff(role: "admin" | "moderator" | "finance" | "support" = "admin"): Promise<Client> {
  const c = await login();
  await ownerQuery("UPDATE users SET staff_role = $2 WHERE id = $1", [c.id, role]);
  const fresh = await login(c.phone); // new session picks up the role
  const setup = await fresh.req("POST", "/api/auth/mfa/setup", {});
  if (setup.status !== 200) throw new Error(JSON.stringify(setup.json));
  const v = await fresh.req("POST", "/api/auth/mfa/verify", { code: totp(setup.json.secret) });
  if (v.status !== 200) throw new Error(JSON.stringify(v.json));
  return fresh;
}

// ---- Images ----
const photoCache = new Map<string, Buffer>();

/** A textured, sharp photo (high Laplacian variance). Different seeds give different bytes. */
export async function photo(seed = 0, opts: { blurred?: boolean; format?: "jpeg" | "png" } = {}) {
  const key = `${seed}:${opts.blurred}:${opts.format}`;
  if (photoCache.has(key)) return photoCache.get(key)!;
  let img = sharp({ create: { width: 900, height: 700, channels: 3, background: { r: 40 + (seed % 200), g: 90, b: 140 }, noise: { type: "gaussian", mean: 128, sigma: 60 } } });
  let buf = await img.png().toBuffer();
  img = sharp(buf);
  if (opts.blurred) img = img.blur(25);
  buf = opts.format === "png" ? await img.png().toBuffer() : await img.jpeg({ quality: 85 }).toBuffer();
  photoCache.set(key, buf);
  return buf;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/'/g, "&#39;");

/** A synthetic phone "About" screen with private identifiers on it. */
export async function aboutScreenshot(lines: [string, string][], rtl = false) {
  const W = 1170;
  const rowH = 110;
  const H = 200 + lines.length * rowH;
  const rows = lines
    .map(([label, value], i) => {
      const y = 200 + i * rowH;
      const [lx, la, vx, va] = rtl ? [W - 60, "end", 60, "start"] : [60, "start", W - 60, "end"];
      return `<text x="${lx}" y="${y}" text-anchor="${la}" font-size="44" fill="#111">${esc(label)}</text>
              <text x="${vx}" y="${y}" text-anchor="${va}" font-size="44" fill="#555">${esc(value)}</text>`;
    })
    .join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect width="100%" height="100%" fill="#fff"/>
    <text x="${W / 2}" y="110" text-anchor="middle" font-size="56" font-weight="bold" fill="#000">${rtl ? "حول" : "About"}</text>
    <g font-family="Arial, Helvetica, sans-serif">${rows}</g></svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

export const IPHONE_ABOUT: [string, string][] = [
  ["Name", "Sara's iPhone"],
  ["iOS Version", "17.5.1"],
  ["Model Name", "iPhone 13"],
  ["Model Number", "MLPF3LL/A"],
  ["Serial Number", "C39XK2JHN72Q"],
  ["Capacity", "128 GB"],
  ["IMEI", "35 209900 176148 1"],
];

// ---- Listings ----
export type ListingOpts = {
  category?: "phone" | "laptop";
  brand?: string;
  model?: string;
  storage?: string;
  price?: number;
  quantity?: number;
  condition?: string;
  city?: string;
  pickup?: boolean;
  delivery?: boolean;
  deliveryFee?: number;
};

export async function createPublishedListing(seller: Client, o: ListingOpts = {}) {
  const category = o.category ?? "phone";
  const created = await seller.req("POST", "/api/listings", { category, mode: "manual" });
  const id = created.json.id;
  const specs: Record<string, string> =
    category === "phone"
      ? { brand: o.brand ?? "Apple", model: o.model ?? "iPhone 13", storage: o.storage ?? "128 GB" }
      : { brand: o.brand ?? "Lenovo", model: o.model ?? "ThinkPad T14", processor: "Intel Core i5-1145G7", ram: "16 GB", storage: o.storage ?? "512 GB" };
  const patch = await seller.req("PATCH", `/api/listings/${id}`, {
    specs,
    condition: o.condition ?? "good",
    priceCents: o.price ?? 40000,
    quantity: o.quantity ?? 1,
    city: o.city ?? "Cairo",
    pickupAvailable: o.pickup ?? true,
    deliveryAvailable: o.delivery ?? true,
    deliveryFeeCents: o.deliveryFee ?? 500,
  });
  if (patch.status !== 200) throw new Error(JSON.stringify(patch.json));
  for (const [i, step] of patch.json.missingViews.entries()) {
    const up = await seller.upload(`/api/listings/${id}/photos?view=${step.view}`, await photo(i + 1));
    if (up.status !== 200) throw new Error(JSON.stringify(up.json));
  }
  const pub = await seller.req("POST", `/api/listings/${id}/publish`, { confirm: true });
  if (pub.status !== 200) throw new Error(JSON.stringify(pub.json));
  return { id, productId: pub.json.productId as string };
}

/** Places an offer and completes the sandbox authorization step. */
export async function placeOffer(buyer: Client, body: Record<string, unknown>, action: "approve" | "approve_fail_capture" = "approve") {
  const r = await buyer.req("POST", "/api/offers", { minCondition: "good", quantity: 1, deliveryMode: "either", city: "Cairo", maxDeliveryFeeCents: 1000, expiresInHours: 24, ...body });
  if (r.status !== 200) throw new Error(JSON.stringify(r.json));
  await sandboxSubmit(r.json.authorizeUrl, action);
  return r.json.offerId as string;
}

/** Submits the hosted sandbox payment page, as the buyer's browser would. */
export async function sandboxSubmit(url: string, action: "approve" | "approve_fail_capture" | "decline" | "cancel") {
  const a = await getApp();
  const r = await a.inject({ method: "POST", url, headers: { origin: ORIGIN, "content-type": "application/x-www-form-urlencoded" }, payload: `action=${action}` });
  if (r.statusCode !== 302) throw new Error(`sandbox page returned ${r.statusCode}: ${r.body}`);
}

export async function listingRow(id: string) {
  return (await ownerQuery("SELECT * FROM listings WHERE id = $1", [id]))[0];
}
