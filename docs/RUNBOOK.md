# Runbook

What to do when something is wrong with the public demo. Each entry:
**symptom → check → fix**. Setup and the reasons behind it: [DEPLOYMENT.md](DEPLOYMENT.md).

_Clinic analogy:_ the laminated sheet behind the reception desk: "if the
phones are down, do this", so whoever is on shift doesn't have to guess.

## Quick health check

| Check                                     | Healthy answer                         | Meaning if not                                                                                 |
| ----------------------------------------- | -------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `GET <api>/api/health/live`               | `200 {"status":"ok","commit":"<sha>"}` | Process down or still waking (free plan: up to ~1 min)                                         |
| `GET <api>/api/health/ready`              | `200 {"status":"ok",…}`                | `503` names the dependency that is `down`                                                      |
| `GET <public>/api/health/ready`           | same                                   | If the API URL works but this fails: the Vercel rewrite (wrong host in `apps/web/vercel.json`) |
| `node scripts/smoke-test.ts <public-url>` | every line `ok`                        | The failing line says which part                                                               |

## The first request after a quiet spell is slow or fails

- **Why:** Render's free service sleeps after 15 minutes without traffic and
  takes about a minute to wake; Neon's compute also suspends when idle.
- **Fix:** none needed; reload after a minute. Vercel waits up to 120 s for
  the API, so most first requests just take long. If this is unacceptable,
  the fix is a paid always-on instance (ask first).

## `/api/health/ready` says `database: down`

1. Neon console → project → is the compute **suspended for quota**? (Free:
   100 CU-hours/month.) If so it stays down until the month resets or the plan changes.
2. Was the password rotated? Update `DATABASE_URL` on Render and `PROD_DATABASE_URL` on GitHub.
3. Using the `-pooler` host by mistake? Use the direct host (DEPLOYMENT.md, decision 2).

## `/api/health/ready` says `redis: down`, or logins fail

1. Upstash console → database → **monthly commands**. At 500K the free
   database stops answering until next month. Caches and rate limits fail
   open (slower, still correct); **sessions and job queues need Redis**, so logins fail.
2. Options, cheapest first: wait for the month to reset; raise
   `WORKER_DRAIN_DELAY`/`SWEEP_EVERY`; move to Render's free Key Value
   instance (in-memory, loses sessions on restart); Upstash pay-as-you-go (costs money: decide first).
3. Eviction must be **off** (BullMQ loses jobs otherwise).

## A deploy failed in CI

| Step that failed   | What it means                                                                   | Fix                                                                               |
| ------------------ | ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| 1. migrations      | Nothing was deployed; the old version still runs                                | Read the SQL error; fix the migration in a new commit (never edit an applied one) |
| 2. deploy hook     | Render refused (bad/rotated hook URL)                                           | New hook in Render settings → update the secret → re-run the job                  |
| 3. wait for commit | Render's build or health check failed; Render keeps the **old** version serving | Render dashboard → Events → the failed deploy's logs                              |
| 4. Vercel          | Frontend not updated; API is already new (both versions must work together)     | Re-run the job; check `VERCEL_*` secrets                                          |
| 5. smoke test      | Everything deployed but something is broken for visitors                        | Roll back (below), then debug                                                     |

## Roll back a bad deploy

1. **API:** Render dashboard → service → Events → an earlier successful deploy → **Rollback**.
2. **Frontend:** Vercel dashboard → Deployments → the previous production deployment → **Promote to Production** (instant).
3. **Database:** migrations are not rolled back automatically. Because every
   migration only adds (columns, tables, indexes), the previous code still
   works on the new schema. If a migration must be undone, write a new one that reverses it.
4. Then `git revert` the bad commit on `main` so the next deploy doesn't bring it back.

## Run the demo reset now

GitHub → Actions → **Demo reset** → Run workflow. Or locally:
`DEMO_RESET_CONFIRM=reset-demo-data DATABASE_URL=… REDIS_URL=… npm run demo:reset`.
It wipes every account and booking and reloads the fake data. Logged-in
visitors are logged out (their user rows are gone).

## The nightly reset stopped running

GitHub disables scheduled workflows in a repository with no activity for 60
days. Actions → Demo reset → **Enable workflow**.

## Someone entered real personal or health information

The demo says on every page not to. Run the demo reset now (above): it deletes
every user and booking. Render keeps logs for a limited time; the API does not log request bodies.

## Suspected double booking

Run [`bench/k6/verify-no-double-booking.sql`](../bench/k6/verify-no-double-booking.sql)
against Neon (read-only; Neon's SQL editor works). Expected:
`slots_taken_twice = 0` (the unique indexes make it impossible; see CONCURRENCY.md).
If it is ever not 0: keep the data (do **not** reset), suspend the Render
service so no more bookings happen, and investigate.

## Rotate a secret

Change it at the source (Neon password, Upstash password, Render hook, Vercel
token), then update it on Render and in GitHub's `production` environment,
then re-run the latest deploy. Never paste secrets into issues, commits or chat.
