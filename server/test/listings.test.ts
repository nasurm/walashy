import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { getApp, login, ownerQuery, photo, createPublishedListing, anon } from "./helpers.js";

describe("manual listing", () => {
  it("guides through required info and photos, then publishes only on confirmation", async () => {
    const seller = await login();
    const { json } = await seller.req("POST", "/api/listings", { category: "phone", mode: "manual" });
    const id = json.id;

    let view = (await seller.req("GET", `/api/listings/${id}/edit`)).json;
    const codes = view.readyProblems.map((p: any) => p.code);
    expect(codes).toEqual(expect.arrayContaining(["spec_missing", "condition_missing", "price_missing", "photo_missing"]));
    // Two photos are required; the other views are suggested, not demanded.
    expect(view.missingViews.map((v: any) => v.view)).toEqual(["front", "back"]);
    expect(view.photoSteps.map((v: any) => v.view)).toEqual(["front", "back", "left", "right", "screen_on", "damage"]);

    view = (
      await seller.req("PATCH", `/api/listings/${id}`, {
        specs: { brand: "Samsung", model: "Galaxy S21", storage: "256 GB" },
        condition: "fair",
        defects: "Small scratch on the back",
        priceCents: 25000,
        quantity: 2,
        city: "Alexandria",
        deliveryAvailable: true,
        deliveryFeeCents: 700,
      })
    ).json;
    // A defect was mentioned, so a damage close-up is now requested too.
    expect(view.missingViews.map((v: any) => v.view)).toContain("damage");

    // Publishing early lists what is missing instead of publishing.
    const early = await seller.req("POST", `/api/listings/${id}/publish`, { confirm: true });
    expect(early.status).toBe(422);
    expect(early.json.error.details.problems.length).toBeGreaterThan(0);

    for (const [i, v] of view.missingViews.entries()) {
      const up = await seller.upload(`/api/listings/${id}/photos?view=${v.view}`, await photo(100 + i));
      expect(up.status).toBe(200);
    }
    // No confirmation, no publish.
    expect((await seller.req("POST", `/api/listings/${id}/publish`, {})).status).toBe(400);
    const pub = await seller.req("POST", `/api/listings/${id}/publish`, { confirm: true });
    expect(pub.status).toBe(200);

    const detail = await anon()("GET", `/api/catalog/listings/${id}`);
    expect(detail.status).toBe(200);
    expect(detail.json.title).toBe("Samsung Galaxy S21, 256 GB");
    expect(detail.json.photos).toHaveLength(3); // front, back, and the damage close-up
    expect(JSON.stringify(detail.json)).not.toContain(seller.phone.slice(-7));
  });

  it("rejects identifiers typed into specs or descriptions", async () => {
    const seller = await login();
    const { json } = await seller.req("POST", "/api/listings", { category: "phone", mode: "manual" });
    const r = await seller.req("PATCH", `/api/listings/${json.id}`, { specs: { model_number: "352099001761481" } });
    expect(r.status).toBe(400);
    const r2 = await seller.req("PATCH", `/api/listings/${json.id}`, { description: "IMEI ٣٥٢٠٩٩٠٠١٧٦١٤٨١ included" });
    expect(r2.status).toBe(400);
  });

  it("locks the product identity after publishing", async () => {
    const seller = await login();
    const l = await createPublishedListing(seller);
    const r = await seller.req("PATCH", `/api/listings/${l.id}`, { specs: { model: "iPhone 15" } });
    expect(r.status).toBe(409);
  });
});

describe("private data isolation", () => {
  it("keeps drafts, edits and draft photos private to the seller", async () => {
    const a = await login();
    const b = await login();
    const { json } = await a.req("POST", "/api/listings", { category: "phone", mode: "manual" });
    const up = await a.upload(`/api/listings/${json.id}/photos?view=front`, await photo(7));
    expect(up.status).toBe(200);

    expect((await b.req("GET", `/api/listings/${json.id}/edit`)).status).toBe(404);
    expect((await b.req("PATCH", `/api/listings/${json.id}`, { priceCents: 100 })).status).toBe(404);
    expect((await b.upload(`/api/listings/${json.id}/photos?view=back`, await photo(8))).status).toBe(404);
    expect((await anon()("GET", `/api/catalog/listings/${json.id}`)).status).toBe(404);

    // Draft photos are not served publicly, and signed URLs can't be forged or reused for other files.
    const app = await getApp();
    const pid = up.json.photo.id;
    expect((await app.inject({ url: `/media/public/${pid}/full` })).statusCode).toBe(404);
    expect((await app.inject({ url: up.json.photo.url })).statusCode).toBe(200);
    const forged = up.json.photo.url.replace(/sig=\w+/, "sig=00000000000000000000000000000000");
    expect((await app.inject({ url: forged })).statusCode).toBe(404);
    const otherFile = up.json.photo.url.replace(pid, "00000000-0000-4000-8000-000000000000");
    expect((await app.inject({ url: otherFile })).statusCode).toBe(404);
  });

  it("refuses listings in a category staff haven't opened", async () => {
    const a = await login();
    const res = await a.req("POST", "/api/listings", { category: "laptop", mode: "manual" });
    expect(res.status).toBe(400);
  });

  it("enforces row-level security in the database itself", async () => {
    const a = await login();
    const b = await login();
    const { json } = await a.req("POST", "/api/listings", { category: "phone", mode: "manual" });
    expect(json.id).toBeTruthy();
    // Query as the runtime role with B's identity and no WHERE clause: A's draft must not appear.
    const { pool } = await import("../src/lib/db.js");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.user_id', $1, true)", [b.id]);
      const listings = await client.query("SELECT id FROM listings WHERE status = 'draft'");
      expect(listings.rows.map((r) => r.id)).not.toContain(json.id);
      const users = await client.query("SELECT id FROM users");
      expect(users.rows.map((r) => r.id)).toEqual([b.id]);
      const sessions = await client.query("SELECT user_id FROM sessions");
      expect(new Set(sessions.rows.map((r) => r.user_id))).toEqual(new Set([b.id]));
      await expect(client.query("UPDATE listings SET price_cents = 1 WHERE id = $1", [json.id])).resolves.toMatchObject({ rowCount: 0 });
      await client.query("ROLLBACK");
      // The audit log cannot be altered, even by the database owner role used by the app.
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.system', 'on', true)");
      await expect(client.query("DELETE FROM audit_log")).rejects.toThrow();
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
  });
});

describe("upload safety", () => {
  it("rejects files that aren't images, even with an image name", async () => {
    const s = await login();
    const { json } = await s.req("POST", "/api/listings", { category: "phone", mode: "manual" });
    const html = Buffer.from("<html><script>alert(1)</script></html>");
    expect((await s.upload(`/api/listings/${json.id}/photos?view=front`, html, "x.jpg")).status).toBe(400);
    // A PNG signature followed by garbage (polyglot / truncated file).
    const fake = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("not really a png".repeat(20))]);
    expect((await s.upload(`/api/listings/${json.id}/photos?view=front`, fake, "x.png")).status).toBe(400);
  });

  it("rejects decompression bombs", async () => {
    const s = await login();
    const { json } = await s.req("POST", "/api/listings", { category: "phone", mode: "manual" });
    // 8000x8000 = 64 MP of flat colour compresses to a tiny PNG.
    const bomb = await sharp({ create: { width: 8000, height: 8000, channels: 3, background: "#fff" } }).png().toBuffer();
    expect(bomb.length).toBeLessThan(2_000_000);
    expect((await s.upload(`/api/listings/${json.id}/photos?view=front`, bomb, "big.png")).status).toBe(400);
  });

  it("strips location metadata and flags blurry photos", async () => {
    const s = await login();
    const { json } = await s.req("POST", "/api/listings", { category: "phone", mode: "manual" });
    const withGps = await sharp(await photo(3))
      .withExif({ IFD0: { Make: "TestCam", Model: "Secret Phone" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "30/1 2/1 0/1" } })
      .jpeg()
      .toBuffer();
    expect((await sharp(withGps).metadata()).exif).toBeDefined();
    const up = await s.upload(`/api/listings/${json.id}/photos?view=front`, withGps);
    expect(up.status).toBe(200);
    expect(up.json.blurry).toBe(false);
    const [m] = await ownerQuery("SELECT storage_key FROM media WHERE id = $1", [up.json.photo.id]);
    const { storage } = await import("../src/adapters/storage/index.js");
    const stored = await storage.get(`${m.storage_key}/full.webp`);
    const meta = await sharp(stored!).metadata();
    expect(meta.exif).toBeUndefined();

    const blurry = await s.upload(`/api/listings/${json.id}/photos?view=back`, await photo(4, { blurred: true }));
    expect(blurry.status).toBe(200);
    expect(blurry.json.blurry).toBe(true);
    // A blurry photo doesn't count until it is retaken or the seller chooses to keep it.
    expect(blurry.json.missingViews.map((v: any) => v.view)).toContain("back");
    await s.req("PATCH", `/api/media/${blurry.json.photo.id}`, { keepAnyway: true });
    const view = (await s.req("GET", `/api/listings/${json.id}/edit`)).json;
    expect(view.missingViews.map((v: any) => v.view)).not.toContain("back");
  });

  it("limits upload volume", async () => {
    const s = await login();
    // Fill this user's current hourly window (same window arithmetic as lib/ratelimit.ts).
    const windowStart = new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000);
    await ownerQuery("INSERT INTO rate_limits (key, window_start, count) VALUES ($1, $2, 120)", [`upload:${s.id}:1h`, windowStart]);
    const { json } = await s.req("POST", "/api/listings", { category: "phone", mode: "manual" });
    const r = await s.upload(`/api/listings/${json.id}/photos?view=front`, await photo(9));
    expect(r.status).toBe(429);
  });
});
