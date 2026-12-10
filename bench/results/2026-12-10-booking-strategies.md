# Booking strategies benchmark: one-slot booking storm

**Label:** load-test traffic only. Simulated patients `loadtest.N@example.com`
in a separate `medislot_bench` database. No real users or bookings.

## Date
2026-12-10 (run started 11:17 UTC). Raw JSON: [`2026-12-10-booking-strategies.json`](2026-12-10-booking-strategies.json).

## Command
```bash
docker compose up -d --wait
npm run bench:booking -- --requests 100,500 --rounds 5 --pool 20
# = node --env-file-if-exists=../../.env src/scripts/bench-booking.ts --requests 100,500 --rounds 5 --pool 20
```
Commit: the commit that adds this file (`apps/api/src/scripts/bench-booking.ts`).

## Machine / services
| | |
|---|---|
| Machine | Cloud container, 4 vCPUs, Intel Xeon @ 2.30GHz, 15 GiB RAM, Linux |
| Node | v22.23.5 |
| PostgreSQL | 16.16 (`postgres:16-alpine` in Docker), defaults: `max_connections` 100, `shared_buffers` 128MB |
| Topology | Benchmark client and Postgres on the **same machine**, sharing CPUs. No network hop. |

## Configuration
- Level: **database** (strategy functions called directly, no HTTP, no Express, no Redis).
- For each storm: insert a brand-new future slot, then fire N `claimSlot` calls
  at once (`Promise.all`), each from a different load-test patient.
- App connection pool: **20** (so at most 20 requests are inside Postgres at a time;
  the rest queue in the pool, and that queueing is included in latency).
- N = 100 and 500; 5 rounds each; strategies interleaved within each round.
- One unrecorded warm-up storm (N = 50) per strategy first.
- Latency = time from calling `claimSlot` to its promise settling, per request.
  Throughput = N / wall time of the whole storm.
- Correctness checked from the database after every storm: count of unreleased holds on the slot.

## Results (median of 5 rounds)
| Strategy | N | Wall ms | Req/s | p50 ms | p95 ms | p99 ms | Success | Unavailable | Conflict | Error | Attempts | Wall range |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| pessimistic | 100 | 99.1 | 1009 | 49.9 | 94.1 | 98.1 | 1 | 99 | 0 | 0 | 100 | 90.4–109.0 |
| optimistic | 100 | 23.8 | 4199 | 15.7 | 23.0 | 23.5 | 1 | 80 | 19 | 0 | 100 | 20.2–30.7 |
| constraint | 100 | 33.4 | 2997 | 19.1 | 31.8 | 33.2 | 1 | 0 | 99 | 0 | 100 | 31.4–38.0 |
| serializable | 100 | 27.0 | 3699 | 19.9 | 26.2 | 26.7 | 1 | 99 | 0 | 0 | 119 | 26.0–36.8 |
| pessimistic | 500 | 423.6 | 1180 | 221.5 | 404.9 | 419.9 | 1 | 499 | 0 | 0 | 500 | 363.9–524.0 |
| optimistic | 500 | 76.1 | 6573 | 42.8 | 72.9 | 74.8 | 1 | 480 | 19 | 0 | 500 | 75.0–103.3 |
| constraint | 500 | 142.4 | 3511 | 69.9 | 137.3 | 140.5 | 1 | 0 | 499 | 0 | 500 | 124.0–155.7 |
| serializable | 500 | 78.0 | 6410 | 41.0 | 74.3 | 77.0 | 1 | 499 | 0 | 0 | 519 | 68.3–94.6 |

**Correctness across all 40 recorded storms: exactly 1 success every time, 0 errors,
1 unreleased hold per slot afterwards, 0 double bookings.**

## Raw output
```
--- warm-up done, recording ---
pessimistic  n=100 r=1 wall=109.01ms p50=55.62ms p95=103.99ms ok=1 unavailable=99 conflict=0 error=0 attempts=100 activeHolds=1
optimistic   n=100 r=1 wall=27.95ms p50=19.14ms p95=27.02ms ok=1 unavailable=80 conflict=19 error=0 attempts=100 activeHolds=1
constraint   n=100 r=1 wall=38.03ms p50=24.7ms p95=37.57ms ok=1 unavailable=0 conflict=99 error=0 attempts=100 activeHolds=1
serializable n=100 r=1 wall=36.82ms p50=25.24ms p95=36.04ms ok=1 unavailable=99 conflict=0 error=0 attempts=119 activeHolds=1
pessimistic  n=100 r=2 wall=99.12ms p50=52.56ms p95=94.44ms ok=1 unavailable=99 conflict=0 error=0 attempts=100 activeHolds=1
optimistic   n=100 r=2 wall=30.74ms p50=20.46ms p95=29.86ms ok=1 unavailable=80 conflict=19 error=0 attempts=100 activeHolds=1
constraint   n=100 r=2 wall=36.84ms p50=22.54ms p95=35.65ms ok=1 unavailable=0 conflict=99 error=0 attempts=100 activeHolds=1
serializable n=100 r=2 wall=25.96ms p50=18.61ms p95=25.64ms ok=1 unavailable=99 conflict=0 error=0 attempts=119 activeHolds=1
pessimistic  n=100 r=3 wall=99.15ms p50=49.93ms p95=94.08ms ok=1 unavailable=99 conflict=0 error=0 attempts=100 activeHolds=1
optimistic   n=100 r=3 wall=20.23ms p50=13.69ms p95=19.53ms ok=1 unavailable=80 conflict=19 error=0 attempts=100 activeHolds=1
constraint   n=100 r=3 wall=31.38ms p50=18.66ms p95=30.99ms ok=1 unavailable=0 conflict=99 error=0 attempts=100 activeHolds=1
serializable n=100 r=3 wall=27.04ms p50=17.4ms p95=25.47ms ok=1 unavailable=99 conflict=0 error=0 attempts=119 activeHolds=1
pessimistic  n=100 r=4 wall=90.39ms p50=47.3ms p95=85.91ms ok=1 unavailable=99 conflict=0 error=0 attempts=100 activeHolds=1
optimistic   n=100 r=4 wall=20.86ms p50=13.88ms p95=20.44ms ok=1 unavailable=80 conflict=19 error=0 attempts=100 activeHolds=1
constraint   n=100 r=4 wall=33.36ms p50=19.07ms p95=31.51ms ok=1 unavailable=0 conflict=99 error=0 attempts=100 activeHolds=1
serializable n=100 r=4 wall=26.9ms p50=20.28ms p95=26.2ms ok=1 unavailable=99 conflict=0 error=0 attempts=116 activeHolds=1
pessimistic  n=100 r=5 wall=93.93ms p50=47.56ms p95=89.5ms ok=1 unavailable=99 conflict=0 error=0 attempts=100 activeHolds=1
optimistic   n=100 r=5 wall=23.82ms p50=15.68ms p95=23.02ms ok=1 unavailable=80 conflict=19 error=0 attempts=100 activeHolds=1
constraint   n=100 r=5 wall=32.76ms p50=16.69ms p95=31.82ms ok=1 unavailable=0 conflict=99 error=0 attempts=100 activeHolds=1
serializable n=100 r=5 wall=27.63ms p50=19.93ms p95=27.03ms ok=1 unavailable=99 conflict=0 error=0 attempts=119 activeHolds=1
pessimistic  n=500 r=1 wall=523.97ms p50=251.72ms p95=492.5ms ok=1 unavailable=499 conflict=0 error=0 attempts=500 activeHolds=1
optimistic   n=500 r=1 wall=103.31ms p50=61.78ms p95=96.37ms ok=1 unavailable=480 conflict=19 error=0 attempts=500 activeHolds=1
constraint   n=500 r=1 wall=155.71ms p50=85.88ms p95=148.13ms ok=1 unavailable=0 conflict=499 error=0 attempts=500 activeHolds=1
serializable n=500 r=1 wall=78ms p50=40.96ms p95=74.32ms ok=1 unavailable=499 conflict=0 error=0 attempts=519 activeHolds=1
pessimistic  n=500 r=2 wall=465.02ms p50=242.6ms p95=443.03ms ok=1 unavailable=499 conflict=0 error=0 attempts=500 activeHolds=1
optimistic   n=500 r=2 wall=76.07ms p50=42.79ms p95=72.87ms ok=1 unavailable=480 conflict=19 error=0 attempts=500 activeHolds=1
constraint   n=500 r=2 wall=143.8ms p50=69.93ms p95=139.05ms ok=1 unavailable=0 conflict=499 error=0 attempts=500 activeHolds=1
serializable n=500 r=2 wall=79.45ms p50=41.88ms p95=75.51ms ok=1 unavailable=499 conflict=0 error=0 attempts=519 activeHolds=1
pessimistic  n=500 r=3 wall=423.64ms p50=221.52ms p95=404.85ms ok=1 unavailable=499 conflict=0 error=0 attempts=500 activeHolds=1
optimistic   n=500 r=3 wall=74.99ms p50=40.62ms p95=72.27ms ok=1 unavailable=480 conflict=19 error=0 attempts=500 activeHolds=1
constraint   n=500 r=3 wall=123.97ms p50=66.58ms p95=118.31ms ok=1 unavailable=0 conflict=499 error=0 attempts=500 activeHolds=1
serializable n=500 r=3 wall=71.01ms p50=38.94ms p95=67.98ms ok=1 unavailable=499 conflict=0 error=0 attempts=517 activeHolds=1
pessimistic  n=500 r=4 wall=363.9ms p50=182.79ms p95=343.54ms ok=1 unavailable=499 conflict=0 error=0 attempts=500 activeHolds=1
optimistic   n=500 r=4 wall=75.3ms p50=39.44ms p95=72.05ms ok=1 unavailable=480 conflict=19 error=0 attempts=500 activeHolds=1
constraint   n=500 r=4 wall=142.43ms p50=74.59ms p95=137.33ms ok=1 unavailable=0 conflict=499 error=0 attempts=500 activeHolds=1
serializable n=500 r=4 wall=94.56ms p50=54.27ms p95=88.71ms ok=1 unavailable=499 conflict=0 error=0 attempts=519 activeHolds=1
pessimistic  n=500 r=5 wall=389.56ms p50=205.66ms p95=372.29ms ok=1 unavailable=499 conflict=0 error=0 attempts=500 activeHolds=1
optimistic   n=500 r=5 wall=77.8ms p50=44.87ms p95=75.05ms ok=1 unavailable=481 conflict=18 error=0 attempts=500 activeHolds=1
constraint   n=500 r=5 wall=124.66ms p50=65.64ms p95=119.25ms ok=1 unavailable=0 conflict=499 error=0 attempts=500 activeHolds=1
serializable n=500 r=5 wall=68.28ms p50=36.44ms p95=64.27ms ok=1 unavailable=499 conflict=0 error=0 attempts=519 activeHolds=1
Raw results written to ../../bench/results/2026-12-10-booking-strategies.json
```

## Analysis
1. **All four are correct.** Every storm produced exactly one hold. Differences are speed and failure style.
2. **Pessimistic is ~4–5× slower in a storm.** Every request must take the row lock in
   turn, even though 99% will only find the slot taken. Requests queue on the lock one
   at a time (~1 ms each here), so wall time grows linearly with N (≈0.85 ms × N).
   Worse, each waiting request **holds a pool connection** while it waits: with a pool
   of 20, a storm on one slot can occupy all 20 connections and delay unrelated requests.
3. **Optimistic and serializable are fastest (≈6,400–6,600 req/s at N = 500).** Losers
   do a plain read, see the slot taken, and leave without waiting on a lock. About 19
   requests per storm (the ones that read before the winner committed) lose at the
   version check (`conflict`) in optimistic. In serializable the same racers are aborted
   by Postgres (40001) and retried: 19 extra attempts per storm (500 → 519), then see "unavailable".
4. **Constraint-only sits in between (≈3,500 req/s).** It never reads first, so *every*
   loser inserts, waits for the winner's transaction, gets a unique violation and rolls
   back. That is more work per loser than a read.
5. **Limits of this test.** One slot, 99.8% losers: the worst case for contention, not
   normal traffic. Same-machine client and DB, no HTTP. Pool size fixed at 20. Normal
   mixed traffic and HTTP-level numbers: **Not measured yet** (see the k6 runs).

Decision based on this: ADR 0015 (default = optimistic).
