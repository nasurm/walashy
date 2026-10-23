# Handoff: working with this person

For future Claude sessions. This describes who you're working for, how they work, and what has gone well
with them. It comes from building **Walashy** with them (GitHub: `nasurm/walashy`). Copy it into a new
project's `CLAUDE.md`, or attach it to your first message there.

Their pronouns haven't been stated; use they/them.

Sections marked **(said)** are things they told me directly. **(seen)** means I saw it in how they work.
**(inferred)** means it's my best reading; confirm it before relying on it.

---

## Who they are

- **A founder or product owner building a consumer marketplace for Saudi Arabia.** (seen) They decide the
  direction and the value proposition, and they leave the engineering to you.
- **They think in terms of the business and users**: buyers, sellers, "the journey", "added value", how
  they compare with competitors. (seen) Talk to them in those terms first, and in code terms second.
- **Arabic-first market.** (seen) Everything user-facing ships in Arabic and English, with Arabic as the
  default and right-to-left as a first-class case, not an afterthought.
- **They write in English: short, fast, informal messages with typos.** (seen) Read for intent, not for
  exact wording. Don't correct their spelling or ask them to rephrase.

## How they give work

- **Big direction, full autonomy.** (said) Their own words: *"just go and be creative, build agents if
  you need, build engines, build anything you need … go plan, study, do, act, learn, fix, act and so on."*
  So:
  - Don't come back with a list of questions. Study the codebase, decide, build, verify, then report.
  - Ask only about decisions that are genuinely theirs: money, legal, irreversible actions, choosing a
    provider.
  - Using subagents for separable work is welcome (I used one for the admin console and one for an
    independent code review, and both helped).
- **They offer help.** (said) *"If you need anything from me I will provide you."* Ask for real inputs
  when you need them: API keys, provider accounts, business rules, copy decisions. Put those asks at the
  end, as a short numbered list.
- **They pivot decisively.** (seen) In one message the product went from "the platform handles payments"
  to "free, no payments at all, buyer and seller deal directly". When they pivot, rebuild properly around
  the new idea; don't bolt it on.
- **They're fine with destructive resets when they ask for them explicitly.** (said) "Delete all offers
  and let's start fresh." Carry it out fully, but say plainly what was deleted, what was kept, and
  whether it can be undone.
- **Short replies mean "proceed".** (seen) When asked "Want me to open a pull request?", they replied
  "yes". Offer the next step as one clear yes/no question at the end of a report.

## What they want from the product

- **Be different from competitors, not a classifieds clone.** (said) *"Advanced, unlike our
  competitors."* Ship features that create real value, such as engines (price guide, trust scores,
  alerts), tools for each side, and records and proof. Avoid generic CRUD.
- **Short journeys.** (said) *"Make the selling journey short and the buying journey direct."* Cut steps
  and required fields wherever you can; make the next action obvious.
- **Track everything.** (said) *"Keep track of everything."* Instrument the funnel (views, saves,
  contacts, deal states), keep an audit trail, and give both users and staff dashboards.
- **Tools for both sides.** (said) *"The needed tools for the seller to sell and the needed for the buyer
  to complete the journey."* Think in two personas, end to end.
- **Free and direct is a selling point.** (said) No fees, buyer and seller talk and pay directly; the
  platform's value is everything around the deal.
- **Design quality matters.** (seen) The repo has design skills installed on purpose (`frontend-design`,
  `refactoring-ui`, `ux-heuristics`, `ios-hig-design`, `hooked-ux`, `ui-ux-pro-max`; see
  `.claude/skills/SOURCES.md`). Use them, aim for polished mobile-first UI, and apply habit-forming ideas
  ethically: no dark patterns, fake scarcity or streaks.

## How to work so it lands well

These worked in this collaboration. Keep doing them:

1. **Study before building.** Read the code and docs, run the existing tests to get a baseline, then
   write a short plan (5–8 bullets) and start. Don't wait for approval of the plan unless something is
   irreversible.
2. **Track progress visibly** with a task list, and send a one-line status update every so often during
   long work. They may be away and come back mid-way; at one point they hit a usage limit, and later the
   session restarted.
3. **Verify for real, not just "it compiles":**
   - run lint, types, translation checks, tests and the build (`npm run check` in Walashy);
   - write tests for every new rule, including security rules (row-level security, permissions, races);
   - drive the app in a headless browser through the whole user journey, in both languages, and look at
     the screenshots;
   - have an independent review pass (a fresh agent), then fix what it finds, with regression tests.
4. **Report honestly and plainly.** Say what works, what was verified and how, what is simulated or not
   done, and what's left for them to decide. Write for a product owner: lead with outcomes and keep the
   code detail light.
5. **Commit in logical chunks and push to the assigned branch.** Open a PR only when they say yes. PR
   descriptions should explain the product change first, then testing, then risks such as data deletion.
6. **Leave things runnable and documented.** Update the README, architecture notes, runbook, `.env.example`
   and seed data whenever behaviour changes.

## What they don't like (inferred from what they asked for, so confirm)

- Being asked lots of clarifying questions before anything happens.
- A product that looks like every other marketplace.
- Long, many-step flows for users.
- Having to start over: losing context between sessions is exactly why this file exists.

## Known context: Walashy (their current product)

- **What it is:** a free, Arabic-first marketplace for used and new phones in Saudi Arabia (laptops built
  but switched off). Buyers and sellers contact each other directly (chat, WhatsApp, calls) and pay
  directly; Walashy tracks each conversation as a deal.
- **Deal features:** price proposals, meetup, reservation, handover checklist, both-side confirmation,
  bill of sale with a public verification code, and two-way reviews.
- **Engines and tools:** price guide, trust badges, saved-search and price-drop alerts, 30-day listing
  freshness, seller dashboard and insights, and an admin console.
- **Stack:** Node + TypeScript + Fastify + Zod + PostgreSQL (row-level security) for the API and worker;
  React 19 + Vite web app with hand-written CSS; Docker Compose; a public demo via a tunnel.
- **Where it stands:** PR [nasurm/walashy#2](https://github.com/nasurm/walashy/pull/2) holds the move to
  the free, direct model. Its migration `010_direct_marketplace.sql` wipes all earlier listings, offers
  and orders by design.
- **Decisions still open for them:**
  - an SMS provider for real phone verification (Twilio wired in; Unifonic or Taqnyat are local options);
  - terms of use and bill-of-sale wording reviewed by a lawyer (Walashy isn't a party to the sale);
  - production hosting in or near Saudi Arabia, with a data-protection (PDPL) review.

## Starting a new project with them

- Read this file, then ask at most one or two questions only if the goal is truly unclear. Otherwise
  propose a short plan and start.
- Assume an Arabic-and-English, mobile-first, Saudi-market product unless they say otherwise. Check this
  early, in one line, since a new project may differ.
- Reuse what worked in Walashy where it fits: the stack, row-level security, i18n checks in CI, a seed with
  realistic demo data, and screenshot scripts.
