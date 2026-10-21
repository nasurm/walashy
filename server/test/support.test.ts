import { describe, expect, it } from "vitest";
import { createPublishedListing, dealState, login, openDeal, ownerQuery, photo, staff } from "./helpers.js";

/** A deal in progress between a new seller and a new buyer. */
async function deal(opts: { quantity?: number } = {}) {
  const seller = await login();
  const buyer = await login();
  const l = await createPublishedListing(seller, { quantity: opts.quantity ?? 1 });
  const id = await openDeal(buyer, l.id, "Is it still available?");
  return { seller, buyer, listingId: l.id, dealId: id };
}

describe("deal problems and help requests", () => {
  it("lets either side report a problem the other side and staff can answer, and keeps it private from others", async () => {
    const { seller, buyer, dealId } = await deal();
    expect((await dealState(buyer, dealId)).deal.canReport).toBe(true);

    const short = await buyer.req("POST", "/api/support", { kind: "deal_issue", conversationId: dealId, reason: "no_show", body: "late" });
    expect(short.status).toBe(400);
    const created = await buyer.req("POST", "/api/support", { kind: "deal_issue", conversationId: dealId, reason: "no_show", body: "We agreed on 7pm and the seller never came." });
    expect(created.status).toBe(200);
    const id = created.json.id;
    // One open problem per deal, from either side.
    expect((await seller.req("POST", "/api/support", { kind: "deal_issue", conversationId: dealId, reason: "other", body: "The buyer is asking for my bank details." })).status).toBe(409);

    // The other person is told, can read and reply; a stranger can't see it, or report on the deal.
    expect((await seller.req("GET", "/api/notifications")).json.notifications.some((n: any) => n.link === `/support/${id}`)).toBe(true);
    const reply = await seller.req("POST", `/api/support/${id}/messages`, { body: "My car broke down, I messaged them in the chat." });
    expect(reply.status).toBe(200);
    expect(reply.json.role).toBe("seller");
    expect(reply.json.deal).toMatchObject({ id: dealId, openedBy: "buyer" });
    const stranger = await login();
    expect((await stranger.req("GET", `/api/support/${id}`)).status).toBe(404);
    expect((await stranger.req("POST", "/api/support", { kind: "deal_issue", conversationId: dealId, reason: "other", body: "I am not in this deal at all." })).status).toBe(404);

    // Photos are private to the request.
    const up = await buyer.upload(`/api/support/${id}/photos`, await photo(7));
    expect(up.status).toBe(200);
    const photoUrl = up.json.photos[0].url;
    expect((await buyer.req("GET", photoUrl)).status).toBe(200);
    expect((await stranger.req("GET", photoUrl)).status).toBe(404);

    // The deal room shows the open problem; staff resolve it and both sides hear.
    expect((await dealState(seller, dealId)).deal.openIssue.id).toBe(id);
    const admin = await staff("support");
    expect((await admin.req("GET", "/api/admin/support")).json.tickets.some((t: any) => t.id === id)).toBe(true);
    expect((await admin.req("POST", `/api/admin/support/${id}/resolve`, { status: "resolved", resolution: "Both sides heard; the seller apologised." })).status).toBe(200);
    const after = (await buyer.req("GET", `/api/support/${id}`)).json;
    expect(after.status).toBe("resolved");
    expect(after.messages.at(-1).body).toBe("Both sides heard; the seller apologised.");
    expect((await buyer.req("POST", `/api/support/${id}/messages`, { body: "thanks" })).status).toBe(409);
  });

  it("the seller can report the buyer, and problems can still be reported for a while after a deal ends", async () => {
    const { seller, buyer, dealId } = await deal();
    await buyer.req("POST", `/api/conversations/${dealId}/cancel`, { reason: "" });
    const r = await seller.req("POST", "/api/support", { kind: "deal_issue", conversationId: dealId, reason: "other", body: "The buyer sent a fake transfer screenshot." });
    expect(r.status).toBe(200);
    expect((await buyer.req("GET", "/api/support")).json.tickets[0]).toMatchObject({ id: r.json.id, role: "seller", conversationId: dealId });

    // Long after it ended, it goes to a question instead.
    const old = await deal();
    await old.buyer.req("POST", `/api/conversations/${old.dealId}/cancel`, { reason: "" });
    await ownerQuery("UPDATE conversations SET cancelled_at = now() - interval '30 days' WHERE id = $1", [old.dealId]);
    expect((await old.buyer.req("POST", "/api/support", { kind: "deal_issue", conversationId: old.dealId, reason: "other", body: "Something about this old deal." })).status).toBe(409);
  });

  it("takes questions from anyone signed in", async () => {
    const u = await login();
    const r = await u.req("POST", "/api/support", { kind: "question", reason: "safety", subject: "Meeting a seller", body: "Where is the safest place to meet a seller?" });
    expect(r.status).toBe(200);
    expect((await u.req("GET", "/api/support")).json.tickets[0].refNo).toBe(r.json.refNo);
    // Payments are gone, so it isn't a topic any more.
    expect((await u.req("POST", "/api/support", { kind: "question", reason: "payment", subject: "Refund timing", body: "How long does a refund take?" })).status).toBe(400);
  });
});
