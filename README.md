# Walashy

A mobile-first marketplace for used and new phones in Saudi Arabia, Arabic first, with English.
(Laptops are built in but switched off for now; see `ACTIVE_CATEGORIES` in
`server/src/modules/listing-rules.ts`.) Walashy sits between sellers and buyers: sellers list in about three minutes (optionally
by uploading a screenshot of the device's About screen), buyers search in plain language, chat
without sharing phone numbers, make offers, and pay through the platform.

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
| Payments | **Simulated** by a built-in, clearly labelled SANDBOX provider: hosted payment page, authorize/capture for offers, signed webhooks, refunds, disputes, payouts. No live provider is connected yet (see *Before going live*). No escrow is claimed. |
| AI listing assistant | **Working offline**: local OCR (English + Arabic) blacks out IMEI/serial/account details, then rules extract specs. The Claude adapter (`AI_PROVIDER=claude`) is implemented but was not exercised against the live API here (no key); failures fall back to the local reader. |
| Search, chat, offers, sell now, auto-accept, multi-seller checkout, orders, reviews, favourites, reports, admin panel | **Working** |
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
npm run seed:docker             # demo accounts, listings, an authorized offer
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
| عمر / ريم / ماجد / عبدالله | +966500002001 / 2002 / 2003 / 2004 | Buyers with authorized offers and reviews |
| Walashy Admin | +966500009999 | Admin; needs the authenticator code |

The seed is versioned and additive (`npm run seed` adds only what is missing). It creates ~40
phones, the same model from several sellers, new (retail) prices for savings, buyer offers on many
phones, and completed orders with reviews.

Sample About-screen images for the AI flow are in [seed/](seed/) (English iPhone, Arabic iPhone,
Windows laptop).

## Demo walkthrough

1. **Browse and search.** Type `2 iphone 13 under 1700 with delivery` or `٢ ايفون ١٣ أقل من ١٧٠٠ ريال توصيل`.
   Each understood filter appears as a removable chip; cards show the total for the quantity,
   including delivery. Switch language from the header.
2. **Sign in.** Any action that needs an account (buy, offer, chat) sends you to OTP sign-in and back.
3. **AI-assisted listing.** Sell → New listing → Phone → *Read it from a screenshot*. Follow the
   iPhone/Android/Windows/Mac steps, upload `seed/sample-about-iphone.png`, and review the draft.
   The serial number and IMEI are blacked out, fields read from the screen carry a scan icon, and
   uncertain ones ask for confirmation. Condition, battery health and price are never filled in.
4. **Guided photos.** One view at a time (front, back, sides, screen on, plus damage if you
   mentioned any). Blurry shots are flagged with *Retake* or *Keep it*.
5. **Publish.** The preview lists anything missing; publishing needs the confirmation tick.
6. **Manual listing.** Same flow with *Enter the details myself*.
7. **Offers and Sell now.** As متجر الجوالات, Sell → iPhone 13 128 GB shows عمر's offer
   (1,500 SAR × 2) with net proceeds after the 5% fee. *Sell now* asks for confirmation, then
   captures the authorized payment. Turn on *Accept offers automatically* with a minimum net to see
   the opt-in rule.
8. **Make an offer.** As a buyer: any listing → *Make an offer* → authorize on the sandbox page
   (held, not charged).
9. **Multi-item checkout.** Add 10 ThinkPads and an iPhone to the cart → one payment, two
   fulfilments. On the sandbox page choose *Pay* or *Decline* (a decline releases the stock).
10. **After the sale.** Seller marks the order sent, buyer confirms receipt, the payout is
    scheduled, and the buyer can leave one verified review. *Buy again* refills the cart.
11. **Chat.** Message a seller; typed phone numbers (also in Arabic digits) and e-mails are hidden.
12. **Admin.** Sign in as the admin, enter the authenticator code in Account, then Admin. It covers
    reports, removing listings, verifying sellers, roles, refunds (finance/admin only), simulated
    disputes, payouts, fees, AI settings, audit log and jobs.

## Tests and checks

```bash
npm run check            # lint + types + tests + build (what CI runs)
npm run restore:verify   # proves the newest backup restores
npm run screenshots      # captures EN/AR screens with the local Edge/Chrome
```

Server tests run against a separate `walashy_test` database (54 tests). They cover:

- OTP limits per phone and IP, code burning after 5 tries, and Arabic error messages.
- Isolation between users at the API and the database row-level-security level; signed media URLs.
- Rejection of non-images, polyglots and decompression bombs; EXIF/GPS stripping; blur detection.
- Real OCR on English and Arabic About screens, redaction, AI failure fallback, and the AI-off path.
- Competing offers and tie-breaking, a stale "Sell now" being refused, two sellers racing for one
  offer, auto-accept rules, and failed captures.
- Concurrent checkouts that must not oversell, idempotency keys, duplicate, forged and replayed
  webhooks, reconciliation of missed webhooks, payment failures, late payments after expiry,
  refunds, disputes and payouts.

## Before going live in Saudi Arabia

These need a decision from you. Until then live payments stay off.

1. **Payment provider.** It must be licensed in KSA, support marketplace split payouts to sellers,
   offer hosted checkout and webhooks, and support mada, Apple Pay and STC Pay. Candidates to
   evaluate: Moyasar, HyperPay, Tap Payments, Checkout.com. Confirm with the provider whether it
   offers held funds or escrow before the site describes payments that way. Then add a
   `PaymentProvider` adapter (the sandbox shows the exact contract) and switch `PAYMENT_PROVIDER`.
2. **Fee model and VAT.** The platform fee is 5% of the item price (Admin → Settings). Decide
   whether listed prices include 15% VAT, and whether Walashy must issue ZATCA-compliant
   e-invoices for its fee.
3. **SMS.** Real OTP needs a provider with a registered Saudi sender ID (Twilio Verify is wired
   in; Unifonic and Taqnyat are common local options).
4. **Hosting.** A cloud host in or near KSA with managed Postgres and object storage, and a
   review of personal-data rules (PDPL) for where data is stored.
5. **Production mode.** Set `NODE_ENV=production` with real secrets; the app refuses to start
   with development secrets, on-screen OTP, test payments, or the development database passwords.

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
- Payments, payouts and disputes are simulated. Delivery tracking is a free-text note (no courier
  integration). Notifications are in-app (polling) plus logged SMS; there is no web push.
- The catalog cache is per instance (15 s); with several instances, add Redis pub/sub.
- HEIC photos are rejected with instructions (iPhone "Most Compatible" setting); there is no converter.
- The admin panel uses browser prompts for reasons and is functional rather than polished.
