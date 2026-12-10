# Deployment

MediSlot's public demo runs entirely on **free plans**. Prices and limits
below were checked on 2026-12-10; check them again before relying on them.
Nothing here needs a payment method, and nothing should be upgraded without
deciding it on purpose.

> Demo only – not for real medical bookings. The demo holds fake data and is wiped every night.

## Topology

```mermaid
flowchart LR
    B["Browser"] -->|"https://&lt;project&gt;.vercel.app"| V["Vercel (Hobby)<br/>static React app"]
    V -->|"/api/* rewrite (same origin)"| R["Render free web service<br/>Docker: API + worker in one process"]
    R --> N[("Neon Free<br/>Postgres 16, Singapore")]
    R --> U[("Upstash Free<br/>Redis, Singapore, TLS")]
    GH["GitHub Actions"] -->|"1 migrate"| N
    GH -->|"2 deploy hook"| R
    GH -->|"4 vercel deploy"| V
    GH -->|"nightly demo reset"| N
```

| Piece        | Service (plan)                    | Why this one                                                                                                                   | Free-plan limits that matter (checked 2026-12-10)                                                                                                                |
| ------------ | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Frontend     | Vercel (Hobby)                    | Static files on a CDN; its rewrite makes `/api` same-origin, so the HttpOnly session cookie and SameSite=Lax work with no CORS | Non-commercial use only; 100 GB transfer/month; proxied requests time out after 120 s                                                                            |
| API + worker | Render (free web service, Docker) | Runs our existing Dockerfile; health checks; deploy hooks                                                                      | 0.1 CPU / 512 MB; sleeps after 15 min without traffic, ~1 min to wake; 750 instance hours/month; **no free background workers**; no pre-deploy command; no shell |
| Postgres     | Neon (Free)                       | Real Postgres 16, scales to zero                                                                                               | 100 CU-hours/project/month, 1 GB storage per project; compute suspends when idle                                                                                 |
| Redis        | Upstash (Free)                    | Managed Redis with TLS, no server to run                                                                                       | **500K commands/month**, 256 MB                                                                                                                                  |
| CI/CD        | GitHub Actions                    | Already runs our checks                                                                                                        | Free minutes for the repo's plan                                                                                                                                 |

Sources: render.com/docs/free, render.com/docs/blueprint-spec,
neon.com/faqs/free-plan-limits-and-quotas, upstash.com/docs/redis/overall/pricing,
vercel.com/docs/plans/hobby, vercel.com/changelog/cdn-origin-timeout-increased-to-two-minutes.

## Decisions (ADR 0021)

1. **Worker inside the API container** (`apps/worker/src/all-in-one.ts`).
   Render has no free background workers. The worker's jobs are tiny for a
   demo. One worker however many API processes; SIGTERM lets it finish the
   job in progress first. With real users: run `node apps/worker/src/main.ts`
   as a separate service (Render Starter, ~$7/month, **ask before paying**).
2. **Neon _direct_ connection, not the `-pooler` host.** Neon's pooler is
   PgBouncer in transaction mode: each transaction may land on a different
   server connection. We rely on session state twice: every pooled
   connection sets `timezone=UTC`, and the Concurrency Lab holds a
   session-level advisory lock across statements. We open only ~8
   connections (API 5 + worker 3), far below Neon's direct limit.
3. **Upstash with a Redis command budget.** An idle worker with BullMQ's
   defaults sends ~9 commands/s (measured: `bench/results/2026-12-10-redis-idle-worker-commands.md`),
   enough to use the monthly free allowance in under a day. Production
   settings cut it to ~1.2/s while awake (~116 awake hours/month of headroom);
   Render's sleep stops it entirely when nobody visits.
4. **Deploys only from CI**, after lint, types, 250+ tests, browser tests and
   the Docker build pass (`autoDeployTrigger: off` in `render.yaml`;
   `git.deploymentEnabled: false` in `vercel.json`). Order: migrate → API → wait until the API reports
   the new commit → frontend → smoke test.
5. **Email is printed to the logs, SMS is mocked.** The demo's addresses are
   all `@example.com`; no email provider (and no cost) is needed yet.

## Environment variables

### Render (`medislot-api`), most set by `render.yaml`

| Variable                                                         | Value                                                                                                              | Secret?                      |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ---------------------------- |
| `DATABASE_URL`                                                   | Neon **direct** string, e.g. `postgresql://user:pass@ep-xxx.ap-southeast-1.aws.neon.tech/medislot?sslmode=require` | yes (typed in the dashboard) |
| `REDIS_URL`                                                      | Upstash `rediss://default:<password>@<host>.upstash.io:6379`                                                       | yes                          |
| `NODE_ENV`                                                       | `production` (secure cookies; refuses `RATE_LIMITS=off` and seeding)                                               | no                           |
| `TRUST_PROXY_HOPS`                                               | `2` (Vercel + Render's router) — see "Verify after the first deploy"                                               | no                           |
| `WEB_CONCURRENCY`                                                | `1` (0.1 CPU)                                                                                                      | no                           |
| `DB_POOL_MAX` / `WORKER_DB_POOL_MAX`                             | `5` / `3`                                                                                                          | no                           |
| `WORKER_DRAIN_DELAY` / `WORKER_STALLED_INTERVAL` / `SWEEP_EVERY` | `300` / `300` / `300`                                                                                              | no                           |
| `PORT`                                                           | set by Render; the API uses it when `API_PORT` is unset                                                            | no                           |
| `RENDER_GIT_COMMIT`                                              | set by Render; shown by `/api/health/live`                                                                         | no                           |

### GitHub (Settings → Secrets and variables → Actions, environment `production`)

| Name                                 | Kind     | What                                                                      |
| ------------------------------------ | -------- | ------------------------------------------------------------------------- |
| `PROD_DATABASE_URL`                  | secret   | Same Neon direct string (migrations, nightly reset)                       |
| `PROD_REDIS_URL`                     | secret   | Same Upstash URL (nightly reset empties the availability cache)           |
| `RENDER_DEPLOY_HOOK_URL`             | secret   | Render → service → Settings → Deploy Hook                                 |
| `VERCEL_TOKEN`                       | secret   | vercel.com/account/tokens                                                 |
| `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID` | secret   | from `.vercel/project.json` after `npx vercel link` (or project settings) |
| `API_URL`                            | variable | `https://medislot-api.onrender.com` (the Render URL)                      |
| `PUBLIC_URL`                         | variable | `https://<project>.vercel.app`                                            |

Until these exist, the `deploy` job and the nightly reset print "skipping" and pass.

## First-time setup (about 30 minutes, free accounts only)

1. **Neon:** create a project `medislot`, Postgres 16, region _AWS Asia
   Pacific (Singapore)_. Copy the connection string with **pooling turned
   off** (host without `-pooler`).
2. **Upstash:** create a Redis database `medislot`, region _ap-southeast-1
   (Singapore)_, eviction **off** (BullMQ needs every key kept). Copy the `rediss://` URL.
3. **Load the schema and demo data once** (from your machine):
   ```bash
   DATABASE_URL='<neon direct url>' npm run db:migrate
   DEMO_RESET_CONFIRM=reset-demo-data DATABASE_URL='<neon url>' REDIS_URL='<upstash url>' npm run demo:reset
   ```
4. **Render:** New → Blueprint → pick this repository → it reads
   `render.yaml`. Paste `DATABASE_URL` and `REDIS_URL` when asked. If the name
   `medislot-api` is taken, note the URL Render gives and change it in
   `apps/web/vercel.json`. Copy the Deploy Hook URL.
5. **Vercel:** Add New → Project → import this repository, Root Directory
   `apps/web` (framework Vite is detected; `vercel.json` sets the rest,
   including `git.deploymentEnabled: false`, so pushes don't deploy by
   themselves: CI does). Create a token.
6. **GitHub:** create the `production` environment and add the secrets and variables above.
7. Push to `main` (or re-run the latest CI run). Watch the `deploy` job: it
   ends with the smoke test (`scripts/smoke-test.ts`).

## Verify after the first deploy

- `https://<project>.vercel.app` shows the demo banner; log in as `asha.patel@example.com` / `demo-password`.
- `/api/health/ready` → `{"status":"ok"}`; `/api/health/live` shows the commit just pushed.
- **Client IP behind two proxies:** the login rate limit keys on the client
  IP. With `TRUST_PROXY_HOPS=2`, Express takes the second-from-right address
  in `X-Forwarded-For`. Not verified yet against the live proxies: log
  `req.ip` once from Render's logs during a login and adjust the hop count if
  it shows a Vercel or Render address instead of yours.

## Costs

**$0/month** while every service stays on its free plan. Things that would
cost money (each needs a decision first): Render Starter for an always-on
API (~$7/month per service, per third-party summaries; check render.com/pricing),
a separate worker service, Upstash pay-as-you-go ($0.20 per 100K commands),
an email provider.

## Rollback

See [RUNBOOK.md](RUNBOOK.md#roll-back-a-bad-deploy).
