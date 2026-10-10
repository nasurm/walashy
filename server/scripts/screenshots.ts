/**
 * Captures key screens in English and Arabic for design review, using a locally installed
 * Chromium-based browser (Edge or Chrome) through playwright-core. Requires the API (serving the
 * built web app) and the seeded dev database:  npm run build && npm run seed && npm run screenshots
 */
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { chromium, type BrowserContext } from "playwright-core";

const BASE = process.env.BASE_URL ?? "http://localhost:8080";
const OUT = path.resolve(process.env.OUT_DIR ?? "../docs/screenshots");
const BROWSER = process.env.BROWSER_PATH ?? "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";

async function signIn(ctx: BrowserContext, phone: string) {
  const headers = { origin: BASE, "content-type": "application/json" };
  const sent = await ctx.request.post(`${BASE}/api/auth/otp/send`, { headers, data: { phone } });
  const { challengeId, devCode } = await sent.json();
  const v = await ctx.request.post(`${BASE}/api/auth/otp/verify`, { headers, data: { challengeId, phone, code: devCode } });
  if (!v.ok()) throw new Error(`sign-in failed for ${phone}: ${await v.text()}`);
}

async function main() {
  await mkdir(OUT, { recursive: true });
  const browser = await chromium.launch({ executablePath: BROWSER });
  const listings = await (await fetch(`${BASE}/api/catalog/search?q=`)).json();
  const iphone = listings.results.find((r: any) => r.title.includes("iPhone 13, 128"));
  const samsung = listings.results.find((r: any) => r.title.includes("Galaxy"));

  for (const locale of ["en", "ar"] as const) {
    const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: locale === "ar" ? "ar-SA" : "en-US", colorScheme: "light", extraHTTPHeaders: { "ngrok-skip-browser-warning": "1" } });
    await mobile.addInitScript((l) => localStorage.setItem("walashy.locale", l), locale);
    const page = await mobile.newPage();
    const shot = async (name: string, url: string, opts: { full?: boolean; wait?: string } = {}) => {
      await page.goto(`${BASE}${url}`, { waitUntil: "networkidle" });
      if (opts.wait) await page.waitForSelector(opts.wait, { timeout: 10_000 }).catch(() => {});
      await page.waitForTimeout(400);
      await page.screenshot({ path: path.join(OUT, `${locale}-${name}.png`), fullPage: !!opts.full });
      console.log(`${locale}-${name}.png`);
    };
    await shot("browse", "/");
    await shot("search", `/?q=${encodeURIComponent(locale === "ar" ? "٢ ايفون ١٣ أقل من ١٧٠٠ ريال توصيل" : "2 iphone 13 under 1700 with delivery")}`);
    if (iphone) await shot("listing", `/l/${iphone.id}`, { full: true, wait: ".spec-list" });
    if (samsung) await shot("listing-fair", `/l/${samsung.id}`);
    await signIn(mobile, "+966500001001"); // seller (seed)
    await shot("sell-hub", "/sell");
    await shot("sell-new", "/sell/new");
    if (iphone) await shot("seller-offers", `/sell/${iphone.id}/offers`, { full: true, wait: ".card" });
    const draft = await mobile.request.post(`${BASE}/api/listings`, { headers: { origin: BASE, "content-type": "application/json" }, data: { category: "phone", mode: "ai" } });
    const { id } = await draft.json();
    await shot("sell-about", `/sell/${id}`);
    await shot("sell-photos", `/sell/${id}?step=photos`);
    await shot("sell-condition", `/sell/${id}?step=condition`);
    await mobile.request.delete(`${BASE}/api/listings/${id}`, { headers: { origin: BASE } });
    await mobile.clearCookies();
    await signIn(mobile, "+966500002001"); // buyer (seed)
    if (iphone) {
      await page.goto(`${BASE}/l/${iphone.id}`, { waitUntil: "networkidle" });
      await page.getByRole("button", { name: locale === "ar" ? "أضف إلى السلة" : "Add to cart" }).click();
    }
    await shot("cart", "/cart", { wait: ".price" });
    await shot("offer", `/offer/new?product=${iphone?.productId}`);
    await shot("orders", "/orders?tab=offers");
    await mobile.close();
  }

  const desktop = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: "en-US" });
  const dp = await desktop.newPage();
  await dp.goto(`${BASE}/`, { waitUntil: "networkidle" });
  await dp.screenshot({ path: path.join(OUT, "desktop-browse.png") });
  if (iphone) {
    await dp.goto(`${BASE}/l/${iphone.id}`, { waitUntil: "networkidle" });
    await dp.screenshot({ path: path.join(OUT, "desktop-listing.png") });
  }
  const dark = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, colorScheme: "dark" });
  const dk = await dark.newPage();
  await dk.goto(`${BASE}/`, { waitUntil: "networkidle" });
  await dk.screenshot({ path: path.join(OUT, "dark-browse.png") });
  console.log("desktop + dark screenshots done");
  await browser.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
