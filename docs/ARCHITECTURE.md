# Walashy — architecture and implementation plan

Walashy is a free, mobile-first marketplace where Walashy sits between sellers and buyers of used and
new phones (laptops later). Since migration 010 it takes no fees and handles no money: buyers and
sellers contact each other directly and pay each other directly, and Walashy keeps the journey on
record (deals, bill of sale, reviews) and adds the tools around it (price guide, trust, alerts, seller
insights). This document is the short plan the product was built from. `README.md` covers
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
| Payments | None, by design | Buyers pay sellers directly. The deal records the agreed price both sides confirmed. |
| Direct contact | `wa.me` links and `tel:` | WhatsApp with a prefilled message about the listing; no WhatsApp Business API, no stored chats outside Walashy. |
| OTP | Adapter: `dev` (code shown only in development) or `twilio` (Twilio Verify) | Real provider behind the same interface. |
| E-mail | Adapter: `log` (development) or `smtp` via nodemailer (Gmail: `smtp.gmail.com`, 465 SSL / 587 STARTTLS, app password) | Default way to register and sign in: a 6-digit code by e-mail, hashed like phone codes. |
| Storage | Adapter: local private disk with HMAC-signed URLs (S3-compatible adapter is the scale path) | Private by default; only published listing photos are public and cacheable. |

## Module boundaries

```
server/src
  app.ts            HTTP app: plugins, auth context, error handling, routes
  worker.ts         Background worker: jobs table (AI, images, notifications, expiries, matching, reconciliation, payouts)
  lib/              db (transactions + RLS context), sessions, rate limits, crypto, audit, jobs, logger, cache
  lib/              + price-guide (fair-price engine), trust (track records), track (deduplicated listing events)
  adapters/         otp/, ai/, storage/, sms/, email/ — the only code that talks to outside services
  modules/          auth, profile (contact preferences), listings, catalog (search, listing detail, sellers),
                    deals (conversations as deals, direct contact, proposals, reservation, handover, bill of
                    sale, reviews), seller (dashboard, insights, bump, sold elsewhere, tracking), alerts
                    (saved searches, price drops, listing freshness), social (favourites, saved searches,
                    notifications, reports), admin, admin-insights, admin-catalog, banners
  migrations/       Numbered SQL files with checksums (reviewed, never edited after release)
web/src
  ui/               Design tokens + components (Button, Field, Sheet, Price, SpecList, Stepper, states)
  pages/            Browse, Listing, Sign in, Sell (3 steps, manual + AI), Seller dashboard, Listing tools,
                    Deals (inbox + deal room), Bill of sale (+ public check), Saved, Seller page, Account, Admin
```

## Key state machines

- **Listing**: `draft → active ⇄ paused → sold_out | removed` (removed only by the seller or a moderator).
- **Deal** (one per listing and buyer; every conversation is one): `open → agreed → reserved → completed`,
  or `cancelled` from any open state. `agreed` = a price proposal one side made and the other accepted.
  `reserved` = the seller holds the units for this buyer. `completed` needs both `seller_confirmed_at` and
  `buyer_confirmed_at` (a database check), then gets a receipt code. A buyer can't cancel after the seller
  confirmed the handover.
- **Listing** status follows its stock: units left → `active`; none left but a reservation holds some →
  `reserved`; otherwise `sold_out`. Listings `expire` after `LISTING_DAYS` unless renewed or bumped.

## Invariants and how they are enforced

| Invariant | Mechanism |
| --- | --- |
| No overselling | A deal holds units only through `app_deal_hold`, a conditional `UPDATE … WHERE quantity_available >= n` plus `CHECK (quantity_available >= 0)`; `units_held` on the deal says exactly what to give back. |
| Stock moves only through deals | `app_deal_hold` (seller), `app_deal_release` (either person in the deal), `app_listing_sync`: SECURITY DEFINER functions that check the caller, so a buyer cancelling a reservation can return units without being able to write the seller's listing. |
| Numbers are revealed, never published | Phone numbers are encrypted; listings and search expose only "WhatsApp / calls available". A reveal needs sign-in, the seller's opt-in and a daily limit, is audited, and opens a deal. Typed numbers in chat are still masked; sharing your own is a deliberate button. |
| Counts can't be inflated | `listing_events` is unique per listing, kind, viewer and Saudi day; the seller's own activity never counts. |
| Reviews are earned | A review needs a completed deal (both confirmations), one per person per deal, enforced by RLS. |
| Agents never act without authorisation | AI only writes drafts. Publishing, accepting a price, reserving and confirming a handover each need the person's own action; the worker only sends alerts and expires stale listings (with a reminder first). |
| Private data isolation | Server ownership checks on every query **and** Postgres RLS (the app connects as a non-owner role; each request sets `app.user_id` / `app.staff_role` in its transaction). |
| Phone numbers private | Stored encrypted (AES-256-GCM) with an HMAC lookup hash; never returned to other users; phone-like strings in chat are masked. |

## Security notes

Sessions: random 256-bit tokens in `HttpOnly; SameSite=Lax` cookies, stored hashed; state-changing
requests must come from the app's own origin. Admin endpoints require a staff role **and** a TOTP-verified
session. Rate limits (Postgres fixed windows, shared by every instance) cover OTP send/verify, chat, price proposals,
contact reveals, uploads, AI, tracking and receipt checks. Uploads: size limit, magic-byte and decoder checks, pixel limit, re-encode.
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
4. Money (removed in migration 010): payments, checkout, offers, payouts. Replaced by deals: direct contact, proposals, reservation, two-sided handover, bill of sale, reviews both ways; engines for price, trust, alerts and freshness; seller tools.
5. Admin panel with MFA and audit log; web UI; tests for every acceptance item; Docker Compose, CI, backup/restore.

## Design (v2, "graded")

- **Subject**: buying a used phone or laptop from a stranger in Saudi Arabia. Every screen's job is
  *trust and a clear total price*.
- **Signature**: condition is shown as a trade grade stamped on every device photo
  (NEW / A / B / C / D, in Arabic جديد / أ / ب / ج / د), the vocabulary of the refurbished-device
  market, with the plain-language meaning beside it wherever condition is explained. The
  "About this device" spec list keeps the scan icon on values read from the device's own screen.
- **One bold surface**: the home hero in deep palm green with an Al Sadu weave border (the Bedouin
  textile pattern of the Gulf) and the search as a command bar; on desktop it carries the grade
  legend. Everything else is quiet: bone background, hairline borders instead of shadows,
  varied radii.
- **Colour**: palm `#0B3B2D` (hero), action green `#0A6B4F`, date amber `#A85400` (prices to answer),
  sand `#D9C49C` (weave), bone `#F4F5F1`, ink `#13201A`; a matching dark theme.
- **Type**: Bricolage Grotesque for Latin headings and prices, Noto Kufi Arabic for Arabic headings
  (the geometric script of Gulf signage), Figtree / Readex Pro for UI text. All self-hosted.
- **Motion**: one orchestrated hero entrance; everything else responds only to the user.
  `prefers-reduced-motion` turns it off.
- **Heuristics applied**: visible system status on every async step, confirmation for publish /
  reserve / handover / cancel, recognition over recall (grades explained in place, reorder), plain-language
  errors in both languages. Hooked-UX applied ethically: opt-in alerts from favourites and saved searches,
  no streaks, fake scarcity or dark patterns.
