import pg from "pg";
import { describe, expect, it } from "vitest";
import { anon, createPublishedListing, dealState, listingRow, login, openDeal, ownerQuery } from "./helpers.js";

/** Runs SQL as the runtime database role with a user's RLS identity, like the app does. */
async function asApp(userId: string, sql: string, params: unknown[]) {
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT set_config('app.user_id', $1, true)", [userId]);
    const r = await c.query(sql, params);
    await c.query("ROLLBACK");
    return r.rows;
  } finally {
    await c.end();
  }
}

const notifications = async (userId: string, type: string) =>
  ownerQuery("SELECT title, body, link FROM notifications WHERE user_id = $1 AND type = $2 ORDER BY created_at", [userId, type]);

describe("the deal journey", () => {
  it("goes from a question to a confirmed sale with a bill of sale and reviews both ways", async () => {
    const seller = await login();
    const buyer = await login();
    const l = await createPublishedListing(seller, { price: 150_000, quantity: 1 });

    const id = await openDeal(buyer, l.id, "Is it still available?");
    let s = await dealState(seller, id);
    expect(s.deal.status).toBe("open");
    expect(s.conversation.role).toBe("seller");
    expect(s.deal.actions).toMatchObject({ reserve: true, confirm: true, checklist: false });
    await seller.req("POST", `/api/conversations/${id}/messages`, { body: "Yes, it is" });

    // The buyer proposes; only the other side can answer; a counter replaces it.
    const p1 = await buyer.req("POST", `/api/conversations/${id}/proposals`, { priceCents: 130_000 });
    expect(p1.status).toBe(200);
    expect((await buyer.req("POST", `/api/conversations/${id}/proposals/${p1.json.messageId}`, { action: "accept" })).status).toBe(403);
    expect((await seller.req("POST", `/api/conversations/${id}/proposals/${p1.json.messageId}`, { action: "decline" })).json.status).toBe("declined");
    const p2 = await seller.req("POST", `/api/conversations/${id}/proposals`, { priceCents: 140_000 });
    const accepted = await buyer.req("POST", `/api/conversations/${id}/proposals/${p2.json.messageId}`, { action: "accept" });
    expect(accepted.json.status).toBe("accepted");
    expect((await buyer.req("POST", `/api/conversations/${id}/proposals/${p2.json.messageId}`, { action: "accept" })).status).toBe(409);
    expect((await notifications(seller.id, "deal.agreed")).length).toBe(1);

    s = await dealState(buyer, id);
    expect(s.deal).toMatchObject({ status: "agreed", agreedPriceCents: 140_000, totalCents: 140_000 });
    expect(s.messages.map((m: any) => m.kind)).toEqual(["text", "text", "proposal", "proposal", "event"]);

    // Meet in public; no phone numbers in the place.
    expect((await buyer.req("POST", `/api/conversations/${id}/meetup`, { place: "Call 0551234567" })).status).toBe(400);
    expect((await buyer.req("POST", `/api/conversations/${id}/meetup`, { place: "Riyadh Park, main entrance" })).status).toBe(200);

    // Only the seller reserves; reserving takes the phone off the market.
    expect((await buyer.req("POST", `/api/conversations/${id}/reserve`)).status).toBe(403);
    expect((await seller.req("POST", `/api/conversations/${id}/reserve`)).status).toBe(200);
    expect(await listingRow(l.id)).toMatchObject({ status: "reserved", quantity_available: 0 });
    expect((await anon()("GET", `/api/catalog/listings/${l.id}`)).json.status).toBe("reserved");
    expect((await notifications(buyer.id, "deal.reserved")).length).toBe(1);

    // The buyer's checks at the handover.
    expect((await seller.req("PUT", `/api/conversations/${id}/checklist`, { item: "imei_match", done: true })).status).toBe(403);
    const ticked = await buyer.req("PUT", `/api/conversations/${id}/checklist`, { item: "imei_match", done: true });
    expect(ticked.json.checklist.find((c: any) => c.key === "imei_match").done).toBe(true);

    // No reviews or receipt before both confirm.
    expect((await buyer.req("POST", `/api/conversations/${id}/review`, { rating: 5 })).status).toBe(409);
    expect((await buyer.req("GET", `/api/conversations/${id}/receipt`)).status).toBe(409);

    expect((await seller.req("POST", `/api/conversations/${id}/confirm`, { confirm: true })).json.completed).toBe(false);
    expect((await seller.req("POST", `/api/conversations/${id}/confirm`, { confirm: true })).status).toBe(409);
    // After the seller hands it over, the buyer can't walk away from the record.
    expect((await buyer.req("POST", `/api/conversations/${id}/cancel`, { reason: "changed my mind" })).status).toBe(409);
    expect((await buyer.req("POST", `/api/conversations/${id}/confirm`, { confirm: true })).json.completed).toBe(true);
    expect(await listingRow(l.id)).toMatchObject({ status: "sold_out", quantity_available: 0 });

    const receipt = (await buyer.req("GET", `/api/conversations/${id}/receipt`)).json;
    expect(receipt).toMatchObject({ unitPriceCents: 140_000, totalCents: 140_000, quantity: 1, paidDirectly: true, meetup: { place: "Riyadh Park, main entrance" } });
    expect(receipt.code).toMatch(/^[A-Z0-9]{10}$/);
    expect(receipt.checklist.find((c: any) => c.key === "imei_match").done).toBe(true);
    // Anyone holding the bill of sale can check it, without seeing the price.
    const verified = (await anon()("GET", `/api/receipts/${receipt.code}`)).json;
    expect(verified).toMatchObject({ valid: true, quantity: 1 });
    expect(JSON.stringify(verified)).not.toContain("140000");
    expect((await anon()("GET", "/api/receipts/AAAAAAAAAA")).json.valid).toBe(false);

    expect((await buyer.req("POST", `/api/conversations/${id}/review`, { rating: 5, body: "Great seller" })).status).toBe(200);
    expect((await buyer.req("POST", `/api/conversations/${id}/review`, { rating: 4 })).status).toBe(409);
    expect((await seller.req("POST", `/api/conversations/${id}/review`, { rating: 5, body: "On time" })).status).toBe(200);

    const profile = (await anon()("GET", `/api/sellers/${seller.id}`)).json;
    expect(profile.trust).toMatchObject({ sales: 1, rating: { average: 5, count: 1 } });
    expect(profile.reviews[0]).toMatchObject({ rating: 5, as: "seller" });
    const buyerProfile = (await anon()("GET", `/api/sellers/${buyer.id}`)).json;
    expect(buyerProfile.trust.purchases).toBe(1);
    expect(buyerProfile.reviews[0].as).toBe("buyer");
  });

  it("puts a reserved phone back on sale when the buyer cancels", async () => {
    const seller = await login();
    const buyer = await login();
    const l = await createPublishedListing(seller, { quantity: 1 });
    const id = await openDeal(buyer, l.id);
    await seller.req("POST", `/api/conversations/${id}/reserve`);
    expect((await listingRow(l.id)).status).toBe("reserved");
    // The buyer can't write the seller's listing, but cancelling still returns the stock (app_deal_release).
    expect((await buyer.req("POST", `/api/conversations/${id}/cancel`, { reason: "Found one closer, call me 0551234567" })).status).toBe(200);
    expect(await listingRow(l.id)).toMatchObject({ status: "active", quantity_available: 1 });
    const s = await dealState(seller, id);
    expect(s.deal).toMatchObject({ status: "cancelled", cancelledByMe: false });
    expect(s.deal.cancelReason).not.toContain("0551234567");
    expect((await buyer.req("POST", `/api/conversations/${id}/proposals`, { priceCents: 1000 })).status).toBe(409);
  });

  it("never holds more units than the seller has, across competing buyers", async () => {
    const seller = await login();
    const l = await createPublishedListing(seller, { quantity: 2 });
    const [a, b, c] = [await login(), await login(), await login()];
    const ids = [await openDeal(a, l.id), await openDeal(b, l.id), await openDeal(c, l.id)];
    // Buyer c wants both units; the price says so.
    const p = await c.req("POST", `/api/conversations/${ids[2]}/proposals`, { priceCents: 30_000, quantity: 2 });
    await seller.req("POST", `/api/conversations/${ids[2]}/proposals/${p.json.messageId}`, { action: "accept" });
    const results = await Promise.all(ids.map((id) => seller.req("POST", `/api/conversations/${id}/reserve`)));
    const ok = results.filter((r) => r.status === 200).length;
    expect(ok).toBeGreaterThanOrEqual(1);
    const row = await listingRow(l.id);
    expect(row.quantity_available).toBeGreaterThanOrEqual(0);
    const held = await ownerQuery("SELECT coalesce(sum(units_held), 0)::int AS n FROM conversations WHERE listing_id = $1", [l.id]);
    expect(held[0].n + row.quantity_available).toBe(2);
    expect(row.status).toBe(row.quantity_available ? "active" : "reserved");
  });

  it("keeps deals between their two people", async () => {
    const seller = await login();
    const buyer = await login();
    const outsider = await login();
    const l = await createPublishedListing(seller);
    const id = await openDeal(buyer, l.id);
    for (const [method, url, body] of [
      ["GET", `/api/conversations/${id}/messages`, undefined],
      ["POST", `/api/conversations/${id}/proposals`, { priceCents: 1000 }],
      ["POST", `/api/conversations/${id}/reserve`, undefined],
      ["POST", `/api/conversations/${id}/confirm`, { confirm: true }],
      ["POST", `/api/conversations/${id}/cancel`, {}],
      ["GET", `/api/conversations/${id}/receipt`, undefined],
    ] as const)
      expect((await outsider.req(method, url, body)).status).toBe(404);
    // Even straight against the database, as the app's own role, an outsider can't hold or release this deal's stock.
    await expect(asApp(outsider.id, "SELECT app_deal_release($1)", [id])).rejects.toThrow(/not allowed/);
    await expect(asApp(buyer.id, "SELECT app_deal_hold($1)", [id])).rejects.toThrow(/not allowed/);
    await expect(asApp(buyer.id, "SELECT app_deal_release($1)", [id])).resolves.toBeDefined();
  });

  it("follows a seller's pause: the buyer still sees their deal", async () => {
    const seller = await login();
    const buyer = await login();
    const l = await createPublishedListing(seller);
    const id = await openDeal(buyer, l.id, "hello");
    await seller.req("POST", `/api/listings/${l.id}/pause`);
    const s = await dealState(buyer, id);
    expect(s.conversation.listingStatus).toBe("paused");
    expect(s.deal.actions.propose).toBe(false);
    expect((await buyer.req("POST", `/api/conversations/${id}/cancel`, {})).status).toBe(200);
  });
});

describe("deal rules found in review", () => {
  it("freezes price and quantity once a handover is confirmed, so held stock always matches the deal", async () => {
    const seller = await login();
    const buyer = await login();
    const l = await createPublishedListing(seller, { quantity: 5 });
    const id = await openDeal(buyer, l.id);
    await seller.req("POST", `/api/conversations/${id}/confirm`, { confirm: true });
    expect((await listingRow(l.id)).quantity_available).toBe(4);
    expect((await buyer.req("POST", `/api/conversations/${id}/proposals`, { priceCents: 1000, quantity: 3 })).status).toBe(409);
    await buyer.req("POST", `/api/conversations/${id}/confirm`, { confirm: true });
    expect((await listingRow(l.id)).quantity_available).toBe(4);
  });

  it("lets the same buyer start a new deal after one completes or is cancelled", async () => {
    const seller = await login();
    const buyer = await login();
    const l = await createPublishedListing(seller, { quantity: 3 });
    const first = await openDeal(buyer, l.id);
    await buyer.req("POST", `/api/conversations/${first}/cancel`, {});
    const second = await openDeal(buyer, l.id, "Sorry, still want it");
    expect(second).not.toBe(first);
    expect((await openDeal(buyer, l.id)).toString()).toBe(second); // one open deal at a time
    expect((await buyer.req("GET", `/api/catalog/listings/${l.id}/me`)).json.deal).toEqual({ id: second, status: "open" });
    expect((await buyer.req("POST", `/api/conversations/${second}/proposals`, { priceCents: 30_000 })).status).toBe(200);
  });

  it("closes a waiting price when the seller reserves, and keeps the listing status in step with quantity edits", async () => {
    const seller = await login();
    const buyer = await login();
    const l = await createPublishedListing(seller, { quantity: 1 });
    const id = await openDeal(buyer, l.id);
    await buyer.req("POST", `/api/conversations/${id}/proposals`, { priceCents: 30_000 });
    await seller.req("POST", `/api/conversations/${id}/reserve`);
    const s = await dealState(seller, id);
    expect(s.messages.find((m: any) => m.kind === "proposal").meta.status).toBe("replaced");
    expect((await seller.req("GET", "/api/conversations")).json.conversations.find((c: any) => c.id === id).needs).not.toBe("answer_price");
    expect((await listingRow(l.id)).status).toBe("reserved");
    await seller.req("PATCH", `/api/listings/${l.id}`, { quantity: 2 });
    expect(await listingRow(l.id)).toMatchObject({ status: "active", quantity_available: 1 });
  });

  it("won't let a participant rewrite held stock or messages directly in the database", async () => {
    const seller = await login();
    const buyer = await login();
    const l = await createPublishedListing(seller);
    const id = await openDeal(buyer, l.id, "hello");
    await expect(asApp(buyer.id, "UPDATE conversations SET units_held = 5 WHERE id = $1", [id])).rejects.toThrow(/not allowed/);
    await expect(asApp(buyer.id, "UPDATE messages SET body = 'edited' WHERE conversation_id = $1", [id])).rejects.toThrow(/not allowed/);
  });
});

describe("direct contact", () => {
  it("reveals WhatsApp or the number only when the seller allows it, and records the lead as a deal", async () => {
    const seller = await login();
    const buyer = await login(undefined, { locale: "ar" });
    const l = await createPublishedListing(seller, { price: 120_000 });
    expect((await anon()("POST", `/api/listings/${l.id}/contact`, { method: "whatsapp" })).status).toBe(401);
    expect((await buyer.req("POST", `/api/listings/${l.id}/contact`, { method: "whatsapp" })).status).toBe(403);
    expect((await anon()("GET", `/api/catalog/listings/${l.id}`)).json.contact).toEqual({ chat: true, whatsapp: false, calls: false });

    await seller.req("PUT", "/api/me/contact-prefs", { whatsapp: true, calls: false });
    expect((await seller.req("POST", `/api/listings/${l.id}/contact`, { method: "whatsapp" })).status).toBe(400); // own listing
    expect((await buyer.req("POST", `/api/listings/${l.id}/contact`, { method: "call" })).status).toBe(403);

    const r = await buyer.req("POST", `/api/listings/${l.id}/contact`, { method: "whatsapp" });
    expect(r.status).toBe(200);
    expect(r.json.phone).toBe(seller.phone);
    expect(r.json.numberVerified).toBe(true);
    expect(r.json.whatsappUrl).toMatch(new RegExp(`^https://wa\\.me/${seller.phone.slice(1)}\\?text=`));
    expect(decodeURIComponent(r.json.whatsappUrl)).toContain("Walashy");
    expect(decodeURIComponent(r.json.whatsappUrl)).toContain(`/l/${l.id}`);

    // The lead is a deal: the seller can reserve and sell it to this buyer later.
    const s = await dealState(seller, r.json.dealId);
    expect(s.deal.source).toBe("whatsapp");
    expect(s.messages[0]).toMatchObject({ kind: "event", body: "contact_opened", meta: { method: "whatsapp" } });
    expect((await notifications(seller.id, "deal.lead")).length).toBe(1);

    // Again: same deal, no second lead or notification.
    const again = await buyer.req("POST", `/api/listings/${l.id}/contact`, { method: "whatsapp" });
    expect(again.json.dealId).toBe(r.json.dealId);
    expect((await notifications(seller.id, "deal.lead")).length).toBe(1);
    const events = await ownerQuery("SELECT count(*)::int AS n FROM listing_events WHERE listing_id = $1 AND kind = 'whatsapp'", [l.id]);
    expect(events[0].n).toBe(1);
  });

  it("hides typed numbers in chat but lets each person share their own on purpose", async () => {
    const seller = await login();
    const buyer = await login();
    const l = await createPublishedListing(seller);
    const id = await openDeal(buyer, l.id);
    const typed = await buyer.req("POST", `/api/conversations/${id}/messages`, { body: "call me 0551234567" });
    expect(typed.json).toMatchObject({ masked: true });
    expect(typed.json.body).not.toContain("0551234567");
    expect((await buyer.req("POST", `/api/conversations/${id}/share-contact`, { method: "whatsapp" })).status).toBe(200);
    const s = await dealState(seller, id);
    const card = s.messages.find((m: any) => m.kind === "contact");
    expect(card.meta).toMatchObject({ method: "whatsapp", phone: buyer.phone, verified: true });
    expect(card.mine).toBe(false);
  });
});
