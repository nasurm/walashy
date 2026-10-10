# Walashy — architecture and implementation plan

Walashy is a mobile-first marketplace where Walashy sits between sellers and buyers of used and new
phones and laptops. This document is the short plan the MVP was built from. `README.md` covers
running it; `docs/RUNBOOK.md` covers operations and recovery.

## Stack (and why)

| Layer | Choice | Why |
| --- | --- | --- |
| API + worker | Node 24, TypeScript, Fastify 5, Zod | One language end to end, fast, validated schemas, `inject()` makes integration tests cheap. |
| Database | PostgreSQL 16 (only required infrastructure) | Relational constraints, row-level security, `SELECT … FOR UPDATE`/conditional updates for inventory, `SKIP LOCKED` job queue, and storage for sessions and rate limits. No Redis needed for the MVP. |
| Frontend | Vite + React 19 + React Router, hand-written CSS tokens | Small, fast SPA; reusable components; no CSS framework to fight. Served by the API in production. |
| Images | `sharp` | Re-encodes every upload (strips EXIF/GPS, neutralises malformed files), resizes, detects blur. |
| OCR | `tesseract.js` with bundled English data | Runs locally and offline; provides word boxes used to black out IMEI/serial numbers. |
| AI extraction | Adapter: `local` (rules over OCR text) or `claude` (Anthropic Messages API, vision + structured output) | AI is optional. Local mode works with no keys; Claude mode improves accuracy. Manual listing never depends on AI. |
| Payments | Adapter: `sandbox` (built-in, clearly labelled) — live provider chosen after country/currency are confirmed | Hosted checkout page, HMAC-signed webhooks, manual capture for offers, refunds, disputes and payouts, all simulated locally. |
| OTP | Adapter: `dev` (code shown only in development) or `twilio` (Twilio Verify) | Real provider behind the same interface. |
| Storage | Adapter: local private disk with HMAC-signed URLs (S3-compatible adapter is the scale path) | Private by default; only published listing photos are public and cacheable. |

## Module boundaries

```
server/src
  app.ts            HTTP app: plugins, auth context, error handling, routes
  worker.ts         Background worker: jobs table (AI, images, notifications, expiries, matching, reconciliation, payouts)
  lib/              db (transactions + RLS context), sessions, rate limits, crypto, audit, jobs, logger, cache
  adapters/         otp/, payments/, ai/, storage/, sms/ — the only code that talks to outside services
  modules/          auth, listings, media, ai-drafts, catalog, favorites, chat, offers, checkout, orders,
                    payments (webhooks), reviews, reports, notifications, admin
  migrations/       Numbered SQL files with checksums (reviewed, never edited after release)
web/src
  ui/               Design tokens + components (Button, Field, Sheet, Price, SpecList, Stepper, states)
  pages/            Browse, Listing, Sign in, Sell (manual + AI), My listings, Offers, Checkout, Orders, Inbox, Admin
```

## Key state machines

- **Listing**: `draft → active ⇄ paused → sold_out | removed` (removed only by the seller or a moderator).
- **Offer (bid)**: `pending_authorization → active → accepted → fulfilled`; or `expired | cancelled | failed`.
  Payment for an offer is *authorized* at offer time and *captured* only on acceptance.
- **Order** (one per seller per checkout): `pending_payment → paid → shipped | ready_for_pickup → completed`;
  `cancelled` (payment failed/expired, inventory released), `refunded`, `disputed`.
- **Payment**: `created → authorized → succeeded | failed | expired | cancelled`, then `refunded/partially_refunded`, `disputed`.
- **Payout**: `pending → paid | failed | on_hold` (held while an order has an open dispute).

## Invariants and how they are enforced

| Invariant | Mechanism |
| --- | --- |
| No overselling | `UPDATE listings SET quantity_available = quantity_available - n WHERE id = $1 AND quantity_available >= n` inside the checkout transaction plus a `CHECK (quantity_available >= 0)`; listings are locked in a stable order to avoid deadlocks. |
| No double processing of a checkout | `UNIQUE (buyer_id, idempotency_key)` on checkouts; the same key returns the same result. |
| No double processing of a webhook | `UNIQUE (provider, event_id)` on `payment_events`; state transitions are guarded by expected current state. |
| Failed payment never sells | Inventory is reserved, not sold; failure/expiry webhooks and a reservation-expiry job release it. |
| Competing offers | Best offer = highest unit price, then earliest `authorized_at`; acceptance locks the listing and offer rows and re-checks eligibility. "Sell now" must quote the offer it confirms, so a changed best offer returns a conflict instead of selling at a price the seller did not see. |
| Agents never act without authorisation | AI only writes drafts. Publishing, accepting and paying each need a user action; auto-accept runs only under a rule the seller enabled with a minimum net price, and every auto-acceptance is audited. |
| Private data isolation | Server ownership checks on every query **and** Postgres RLS (the app connects as a non-owner role; each request sets `app.user_id` / `app.staff_role` in its transaction). |
| Phone numbers private | Stored encrypted (AES-256-GCM) with an HMAC lookup hash; never returned to other users; phone-like strings in chat are masked. |

## Security notes

Sessions: random 256-bit tokens in `HttpOnly; SameSite=Lax` cookies, stored hashed; state-changing
requests must come from the app's own origin. Admin endpoints require a staff role **and** a TOTP-verified
session. Rate limits (Postgres fixed windows, shared by every instance) cover OTP send/verify, chat, offers,
uploads, AI and checkout. Uploads: size limit, magic-byte and decoder checks, pixel limit, re-encode.
OCR text, chat and listing text are untrusted: the Claude adapter has no tools, its output is a fixed schema
validated again on the server, identifiers are stripped from its output, and it can only fill a draft.

## Scaling path

1. Today: one host, `docker compose up` (Postgres + API + worker), local disk for media.
2. Next: managed Postgres (with PITR), S3-compatible object storage + CDN for public images, API instances
   behind a load balancer (stateless already: sessions, rate limits and jobs live in Postgres), more worker processes.
3. Later, when measured: Redis for rate limits and the catalog cache, a dedicated queue, read replicas for search.

## Build order

1. Foundations: config, DB + migrations + RLS, sessions/OTP, rate limits, audit, jobs, logging.
2. Selling: media pipeline, guided photos, AI draft (local + Claude), listings, publish.
3. Buying: catalog search (plain language + filters), favorites, chat, notifications, reports.
4. Money: sandbox provider, checkout, offers (authorize/capture), sell now, auto-accept, webhooks, refunds, disputes, payouts.
5. Admin panel with MFA and audit log; web UI; tests for every acceptance item; Docker Compose, CI, backup/restore.

## Design plan (from the installed design skills)

- **Subject**: buying a used phone or laptop from a stranger. The job of every screen is *trust and a clear total price*.
- **Signature element**: specs are shown as an "About this device" grouped list (the same shape as the
  phone's own About screen the seller photographed), with every AI-read field marked as such, plus the
  verified/unverified state. This is the single bold move; everything else stays quiet.
- **Colour**: grouped background `#EEF1F4`, surface `#FFFFFF`, ink `#15202B`, muted `#596474`,
  action green `#0B7A55` (buy, publish, sell now), offer amber `#9A4A00` (bids), danger `#B42318`.
- **Type**: Bricolage Grotesque for headings and prices (tabular figures), Figtree for UI text. Self-hosted.
- **Layout**: one column on phones with a five-item bottom tab bar (Browse, Sell, Inbox, Orders, Account),
  44px minimum targets, safe-area padding; the same pages widen to a two-column grid on desktop.
- **Heuristics applied**: system status (every async step shows progress), error prevention (explicit
  confirmation screens for publish, sell now, pay), recognition over recall (reorder, saved filters),
  plain-language errors. Hooked-UX applied ethically: price-drop and new-match notifications that the user
  opted into via favourites and offers; no streaks, fake scarcity or dark patterns.
- **Design sprint (compact)**: the sprint question was "will a seller finish an AI-assisted listing in under
  three minutes, and will a buyer trust the total price?" The storyboard became the two flows in `README.md`
  → *Demo walkthrough*; the test script there is what a five-user Friday test should run.
