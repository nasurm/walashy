# Walashy

A free, mobile-first marketplace for used and new phones in Saudi Arabia, Arabic first, with English.
(Laptops are built in but switched off for now; see `ACTIVE_CATEGORIES` in
`server/src/modules/listing-rules.ts`.)

**Walashy is the place in between, not the cashier.** There are no fees for buyers or sellers and
Walashy never takes or holds money: the buyer talks to the seller directly (in-app chat, or WhatsApp
and calls when the seller allows it) and pays them directly at the handover. What Walashy adds is
everything around the deal:

- **Selling in about a minute**: three steps (what it is, condition and price, two photos), with an
  optional screenshot of the About screen read for you, and the market price for that exact phone
  shown while you price it.
- **Direct contact**: chat always works; WhatsApp and calls are the seller's choice. A number is
  revealed one at a time to a signed-in buyer, rate limited and audited, and every reveal opens a
  tracked deal so nothing is lost when the talk moves to WhatsApp.
- **A deal room for every conversation**: price proposals and counter-offers, an agreed price, a
  meetup plan, the seller reserving it for that buyer, a handover safety checklist (IMEI, accounts,
  screen, battery...), and both sides confirming the handover.
- **Proof**: a bill of sale for every completed deal, with a code anyone can check at `/r/<code>`,
  and reviews both ways (sellers rate buyers too).
- **Engines that make it better than a classifieds board**:
  - *Price guide*: a fair-price range per phone and condition from live listings and completed deals
    (deals count double); every card says "Great price", "Fair price" or "Above market".
  - *Trust*: reply speed and rate, completed sales and purchases, ratings, verified number and
    verified shop, as earned badges.
  - *Alerts*: saved searches ("Alert me") notify on the first matching listing; people who saved a
    phone hear when its price drops, and see the old price.
  - *Freshness*: listings expire after 30 days unless renewed (with a reminder), and a free daily
    bump moves a listing back to the top.
- **Seller tools**: a dashboard (live listings, views, saves, buyers in touch, sales, what's waiting
  on you), per-listing insights (14-day chart, funnel, position in the market, tips), one-tap bump,
  price change, pause, renew, and "sold outside Walashy".
- **Everything is tracked**: views, saves, chats, WhatsApp and call reveals, shares (once per visitor
  per day), every deal state change, and the audit log. Staff see deals, channels and value agreed
  in the admin console.

- Architecture and plan: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- Operations, backups and recovery: [docs/RUNBOOK.md](docs/RUNBOOK.md)
- Screenshots (Arabic and English, phone and desktop): [docs/screenshots/](docs/screenshots/)
- Device library (models, the maker's colours, new prices in Saudi Arabia, real product photos): [device-library/README.md](device-library/README.md)
- Installed design skills and their provenance: [.claude/skills/SOURCES.md](.claude/skills/SOURCES.md)

## What is real and what is simulated

| Area | Status |
| --- | --- |
| Accounts, sessions, roles, staff MFA (TOTP) | **Working** |
| OTP sign-in | **Working with a development stand-in**: the code is shown on screen. Twilio Verify adapter is implemented (`OTP_PROVIDER=twilio`) but untested against a live account. Production refuses the stand-in. |
| SMS notifications | Logged only (`SMS_PROVIDER=log`); Twilio adapter implemented, untested live. |
| Payments | **None, by design.** Buyers pay sellers directly. Walashy records the agreed price both sides confirmed. |
| Direct contact (WhatsApp / calls) | **Working**: opens `wa.me` with a prefilled message about the listing, or shows the number for a call. No WhatsApp Business API is used. |
| Deals, bill of sale, reviews, alerts, price guide, trust, seller insights | **Working** |
| AI listing assistant | **Working offline**: local OCR (English + Arabic) blacks out IMEI/serial/account details, then rules extract specs. The AI reader (`AI_PROVIDER=hub`) goes through the AI hub with this app's key (`AI_HUB_KEY`), like every AI call in the owner's projects; it was not exercised against the live hub here (no key). Failures fall back to the local reader. |
| Search, favourites, reports, admin panel | **Working** |
| Media storage | Private local disk with signed URLs; the S3/CDN adapter is the next step. |
| Error monitoring | Structured logs plus an optional error webhook; no Sentry SDK. |

## Run it

Requirements: Node 22+ (24 recommended), Docker Desktop.

```bash
cp .env.example .env            # then fill the secrets (see comments in the file)
npm install
```

**Option A, everything in Docker (how the public demo runs):**

```bash
npm run up                      # db + api (serves the web app) + worker on http://localhost:8080
npm run seed:docker             # demo accounts, listings, deals and reviews
npm run up:public               # same, plus the ngrok tunnel to NGROK_DOMAIN
```

**Option B, local development with hot reload:**

```bash
npm run db:up                   # Postgres only (port 5433)
npm run migrate && npm run seed
npm run dev                     # API :8080, worker, web :5173 (open http://localhost:5173)
```

Don't run both at once: they share port 8080.

### Demo accounts (seeded)

Sign in with any of these. In development the one-time code appears on the sign-in screen.
Local Saudi format works too (`0500001001`).

| Account | Number | Role |
| --- | --- | --- |
| متجر الجوالات | +966500001001 | Verified shop, Riyadh: iPhones in quantity |
| جوال بلس | +966500001004 | Verified shop, Jeddah: Samsung, some iPhone and Xiaomi |
| ركن التقنية | +966500001003 | Verified shop, Dammam: Pixel, OnePlus, Xiaomi, Honor, refurbished |
| سارة / خالد / نورة / فهد | +966500001002 / 1005 / 1006 / 1007 | Private sellers with one to three phones |
| عمر / ريم / ماجد / عبدالله | +966500002001 / 2002 / 2003 / 2004 | Buyers with deals in progress and completed ones |
| Walashy Admin | +966500009999 | Admin; needs the authenticator code |

The seed is versioned and additive (`npm run seed` adds only what is missing). It creates ~40
phones, the same model from several sellers, new (retail) prices, open deals with price proposals,
completed deals with bills of sale and reviews both ways, WhatsApp/call contact for the shops, two
weeks of listing views, and a saved search. Migration 017 deleted all earlier listings, offers and
orders ("start fresh"); the seed is only for local development and demos, never production.

Sample About-screen images for the AI flow are in [seed/](seed/) (English iPhone, Arabic iPhone,
Windows laptop).

## Demo walkthrough

1. **Browse and search.** Type `2 iphone 13 under 1700 with delivery` or `٢ ايفون ١٣ أقل من ١٧٠٠ ريال توصيل`.
   Each understood filter appears as a removable chip; cards show a price verdict against the market.
   Tap **Alert me** to save the search.
2. **A listing.** See the market range for that phone and condition, the seller's track record
   (reply speed, sales, badges) and how to buy safely. **Message seller** opens a one-tap question
   with an optional price; **WhatsApp** opens WhatsApp with a message about the listing (sign-in needed).
3. **The deal room** (Deals tab). Propose and counter prices, accept, plan the meetup, and follow the
   "next step" card. The seller reserves it; at the handover the buyer ticks the checklist; both
   confirm; the bill of sale appears, with a verification code, and both can review.
4. **Sell.** Sell → New listing → *Enter the details myself* (or *Read it from a screenshot* with
   `seed/sample-about-iphone.png`). Three steps; the price step shows the market range and
   "Sell fast" / "Typical" prices. Two photos are required, more are suggested.
5. **Seller tools.** As متجر الجوالات: Sell shows views, buyers in touch, sales and deals waiting on you;
   a listing's tools page shows the 14-day chart, market position, tips, bump, price change and
   "sold outside Walashy". Account → Contact turns WhatsApp and calls on or off.
6. **Admin.** Sign in as the admin, enter the authenticator code in Account, then Admin: deals (with
   audited transcripts), analytics on deals, value agreed and contact channels, moderation, catalog,
   banners, users, AI settings, audit log and jobs.

## Tests and checks

```bash
npm run check            # lint + types + tests + build (what CI runs)
npm run restore:verify   # proves the newest backup restores
npm run screenshots      # captures EN/AR screens with the local Edge/Chrome
```

Server tests run against a separate `walashy_test` database. They cover:

- OTP limits per phone and IP, code burning after 5 tries, and Arabic error messages.
- Isolation between users at the API and the database row-level-security level; signed media URLs.
- Rejection of non-images, polyglots and decompression bombs; EXIF/GPS stripping; blur detection.
- Real OCR on English and Arabic About screens, redaction, AI failure fallback, and the AI-off path.
- The whole deal journey: proposals and counters, reservations, both-side confirmation, bill of sale
  and its public check, reviews both ways, trust numbers; competing buyers never holding more units
  than exist; a buyer's cancellation putting stock back; deals private to their two people even
  straight against the database.
- Direct contact: reveals only when the seller allows it, recorded once as a lead and as a deal;
  typed numbers hidden in chat, shared numbers on purpose.
- Seller tools and engines: view counting once per visitor per day, dashboard and insights, daily
  bump, sold elsewhere, expiry with reminder and renewal, price-drop and saved-search alerts, and the
  price guide's maths.

## Before going live in Saudi Arabia

1. **SMS.** Real OTP needs a provider with a registered Saudi sender ID (Twilio Verify is wired in;
   Unifonic and Taqnyat are common local options). Without it, phone numbers can't be verified, and
   sellers' WhatsApp numbers show as "not verified".
2. **Terms and safety copy.** Walashy now introduces people who pay each other directly. Have the
   terms of use say so (Walashy isn't a party to the sale and holds no money), and review the safety
   tips and the bill-of-sale wording with a lawyer.
3. **Hosting.** A cloud host in or near KSA with managed Postgres and object storage, and a review of
   personal-data rules (PDPL): sellers' phone numbers are now shown to buyers who ask, so the consent
   wording in Account → Contact matters.
4. **Production mode.** Set `NODE_ENV=production` with real secrets; the app refuses to start with
   development secrets, on-screen OTP, or the development database passwords.

### Rotating the database passwords

The development passwords (`walashy_dev_owner`, `walashy_dev_app`) are in this repository, so
production refuses them. The database keeps whatever passwords it was created with, so change them
in Postgres first, then in `.env`:

```sh
OWNER=$(openssl rand -hex 24); APP=$(openssl rand -hex 24)
docker compose exec db psql -U walashy -d walashy \
  -c "ALTER ROLE walashy PASSWORD '$OWNER'" -c "ALTER ROLE walashy_app PASSWORD '$APP'"
printf 'POSTGRES_PASSWORD=%s\nAPP_DB_PASSWORD=%s\n' "$OWNER" "$APP" >> .env
npm run up:public   # restarts the API and worker with the new passwords
```

## Known limitations

- The public demo runs in development mode: anyone can sign in as any number because the OTP
  code is shown on screen. Treat everything on it as test data. Admin tools also require the
  authenticator code.
- Walashy can't see what happens on WhatsApp: a WhatsApp lead appears as a deal, but the seller
  marks it reserved or sold in Walashy for it to count.
- Notifications are in-app (polling) plus logged SMS; there is no web push yet.
- The catalog cache is per instance (15 s); with several instances, add Redis pub/sub.
- HEIC photos are rejected with instructions (iPhone "Most Compatible" setting); there is no converter.
- Photo files of the listings deleted by migration 017 stay on disk under `MEDIA_DIR/photos`;
  they're no longer referenced and can be deleted.
