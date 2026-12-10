# k6 load tests

Load-test traffic only, against a local copy of MediSlot with fake data.
Results: [`bench/results/2026-12-10-k6-load-tests.md`](../results/2026-12-10-k6-load-tests.md).

| Script                         | What it does                                                                                                                                |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `booking-storm.js`             | N logged-in load-test patients hold the SAME slot at the same instant. Fails unless exactly one wins. `-e STORM=500`                        |
| `browsing.js`                  | Anonymous search / profile / calendar views at a fixed or stepped arrival rate. `-e STAGES=1000,2000 -e STEP=30s`                           |
| `mixed.js`                     | Browsing plus patients holding, confirming, releasing and cancelling. `-e BROWSE_RATE=1200 -e BOOK_RATE=30 -e DURATION=60s -e PATIENTS=200` |
| `lib.js`                       | Login of load-test accounts in `setup()`, helpers                                                                                           |
| `verify-no-double-booking.sql` | Run after a test: counts slots with more than one live claim (must be 0)                                                                    |

## Run

```bash
docker compose up -d --wait
docker compose exec -T postgres psql -U medislot -c "CREATE DATABASE medislot_load"
export DATABASE_URL=postgres://medislot:medislot@localhost:5432/medislot_load
npm run db:migrate && npm run db:seed && npm run loadtest:users -- 500

# terminal 1: the API, rate limits off (k6 logs in from one address)
RATE_LIMITS=off REDIS_URL=redis://localhost:6379/2 WEB_CONCURRENCY=2 node apps/api/src/cluster.ts

# terminal 2: k6 in Docker (no install needed)
npm run k6 -- /k6/booking-storm.js -e STORM=500
npm run k6 -- /k6/browsing.js -e STAGES=2000 -e STEP=30s
npm run k6 -- /k6/mixed.js
docker compose exec -T postgres psql -U medislot -d medislot_load -f - < bench/k6/verify-no-double-booking.sql
```

`RATE_LIMITS=off` is refused when `NODE_ENV=production`. Load-test accounts are
`loadtest.k6.N@example.com` (password `load-test-password`), never created in production.
