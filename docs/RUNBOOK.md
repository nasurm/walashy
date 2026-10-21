# Walashy operations runbook

For whoever keeps Walashy running. Commands run from the repository root.

## Current deployment (single host)

| Part | Where |
| --- | --- |
| Database | `db` container (Postgres 16), volume `walashy_pgdata`, port 5433 on 127.0.0.1 only |
| API + web app | `api` container, port 8080 on 127.0.0.1 only; runs migrations on start |
| Background jobs | `worker` container (AI reading, expiries, matching, reconciliation, payouts) |
| Media | volume `walashy_media` (private; served only through the API) |
| Public HTTPS | `tunnel` container (ngrok) → `api:8080`; TLS terminates at ngrok |

All containers use `restart: unless-stopped`, so they come back after a Docker or machine restart
(Docker Desktop must be set to start at login).

## Everyday commands

```bash
npm run up:public        # build and start db, api, worker and the ngrok tunnel
npm run logs             # follow logs (JSON; phone numbers, tokens and codes are redacted)
docker compose --profile app --profile tunnel ps   # status and health
npm run down             # stop everything (data stays in the volumes)
```

Health: `GET /healthz` (process up), `GET /readyz` (database reachable). Metrics in Prometheus text
format at `GET /metrics` (host-only). The admin panel's Overview shows queue depth and failed jobs.
Walashy holds no money, so there are no payment webhooks or payouts to watch.

## Alerts worth setting up first

| Signal | Threshold | First action |
| --- | --- | --- |
| `/readyz` failing | 2 checks in a row | `docker compose ps`; check `db` health and disk space |
| `walashy_jobs_failed` | > 0 | Admin → Jobs: read `last_error`, fix the cause, press Retry |
| `walashy_jobs_oldest_ready_seconds` | > 300 | The worker is down or stuck: `docker compose restart worker` |
| `walashy_payment_events_unprocessed` | > 0 for 10 min | Check API logs for webhook errors; reconciliation runs every minute |
| 5xx rate | > 1% for 5 min | Logs by `reqId`; roll back if a deploy just happened |

## Backups

```bash
npm run backup            # backups/<timestamp>/{db.dump, media.tgz, manifest.json}
npm run restore:verify    # restores the newest backup into a scratch database and compares
```

Schedule `npm run backup` daily (Windows Task Scheduler or cron) and copy `backups/` to storage
off this machine (an encrypted cloud bucket). A backup that has only ever lived on this host is
not a backup. Run `restore:verify` after each backup; it never touches live data.

**Initial recovery targets (single host):** RPO 24 hours (daily backups), RTO 1 hour.
Moving to managed Postgres with point-in-time recovery brings RPO to minutes.

## Restore after data loss

1. Stop traffic: `docker compose --profile app --profile tunnel stop api worker tunnel`
2. Pick the backup: `ls backups/` and check its `manifest.json`.
3. Restore (replaces the database and media):
   `node scripts/restore.mjs backups/<timestamp> --yes`
4. Start again: `npm run up:public`, then check `/readyz` and the admin Overview.
5. Payments made after the backup exist at the provider but not in the database. Reconciliation
   only checks payments it knows about, so export the provider's transactions for the gap and
   re-create or refund them manually. Record what was done in the incident notes.

## Deploy and roll back

Deploy: `git pull && npm run check && npm run up:public`. The API runs pending migrations before
it starts; if a migration fails the container stops and the previous version is not replaced.

Roll back code: `git checkout <previous tag> && npm run up:public`.
Migrations are additive and never edited after release; if a release added a migration that must
be undone, write a new forward migration that reverses it. Only restore a backup when data is
damaged.

## Incidents

- **Suspected account takeover or abuse**: Admin → Users → Suspend (revokes sessions; audited).
- **Bad listing**: Admin → Listings → Remove (hides photos immediately; seller is notified).
- **A deal goes wrong between two people**: Admin → Deals shows every deal, its timeline and (for
  moderators, audited) the conversation. "Unconfirmed handovers" flags deals where the seller says
  they handed over and the buyer hasn't confirmed for 3 days. Walashy never held the money, so the
  tools are the record, reports, hiding messages and suspending accounts.
- **Listings piling up unanswered**: listings expire after `LISTING_DAYS` (30) unless renewed or
  bumped; the `maintenance.listings` job reminds sellers 3 days before. Check it in Admin → System.
- **AI provider outage or cost spike**: Admin → Settings → turn the AI assistant off, or lower the
  daily budget. Sellers fall back to manual entry automatically.
- **Leaked secret**: rotate it in `.env` and restart. Rotating `DATA_ENCRYPTION_KEY` or
  `LOOKUP_PEPPER` needs a re-encryption migration (not yet written); rotate the others freely.
  Rotate `NGROK_AUTHTOKEN` in the ngrok dashboard.

## Limits of the local host

One machine is a single point of failure: power, disk or network loss takes the site down, and
the tunnel depends on this PC being on. The scaling path in `docs/ARCHITECTURE.md` lists the move
to managed Postgres, object storage, and several API instances behind a load balancer.
