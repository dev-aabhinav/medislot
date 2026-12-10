# k6 load tests: booking storms, browsing, mixed workload; two bottlenecks fixed

**Label:** load-test traffic only. k6 virtual users and 500 load-test patient
accounts (`loadtest.k6.N@example.com`) against a separate `medislot_load`
database filled with the fake demo data (8 doctors, 3 clinics). No real users.

## Date
2026-12-10, between about 15:05 and 16:10 UTC. Raw k6 output for every run is
in [`2026-12-10-k6/`](2026-12-10-k6/) (file names below).

## Machine / services
| | |
|---|---|
| Machine | Cloud container, 4 vCPUs, Intel Xeon @ 2.10GHz, 15 GiB RAM, Linux 6.18 |
| Node | v22.23.5 |
| PostgreSQL | 16.16 (`postgres:16-alpine` in Docker), default settings; `pg_stat_statements` enabled for the profiling run |
| Redis | 7.4 (`redis:7-alpine` in Docker), database 2 for these tests |
| k6 | 2.4.0 (official `grafana/k6:2.4.0` Docker image, `--network host`) |
| Topology | k6, the API, Postgres and Redis all on the **same 4-vCPU machine**, no network hop. k6 itself used 0.4–1 core (CPU samples in `cpu-*.txt`). Absolute numbers are for this box only, not a production claim. |

## Setup and commands
```bash
docker compose up -d --wait
docker compose exec -T postgres psql -U medislot -c "CREATE DATABASE medislot_load"
export DATABASE_URL=postgres://medislot:medislot@localhost:5432/medislot_load
npm run db:migrate && npm run db:seed && npm run loadtest:users -- 500

# API (re-seeded + Redis db 2 flushed before each mixed run; restarted before every run)
RATE_LIMITS=off REDIS_URL=redis://localhost:6379/2 BOOKING_STRATEGY=<strategy> \
  WEB_CONCURRENCY=<1|2|3> node apps/api/src/cluster.ts

# k6 (from the repo root)
npm run k6 -- /k6/booking-storm.js -e STORM=500
npm run k6 -- /k6/browsing.js -e STAGES=2000 -e STEP=30s
npm run k6 -- /k6/mixed.js -e BROWSE_RATE=1200 -e BOOK_RATE=30 -e DURATION=60s -e PATIENTS=200
# every run also used: --summary-trend-stats "avg,min,med,p(90),p(95),p(99),max"

# after storms and mixed runs
docker compose exec -T postgres psql -U medislot -d medislot_load -f - < bench/k6/verify-no-double-booking.sql
```
`RATE_LIMITS=off`: k6 logs in hundreds of accounts from one address; the
login limit (20 per 15 min per IP) would stop it. The flag is refused when
`NODE_ENV=production`. Logins happen in k6 `setup()`, outside the measurements.

"Before" = commit before this record (one API process, no search cache).
"After" = this commit: `WEB_CONCURRENCY=2` (cluster) and the 5 s search cache (`SEARCH_CACHE_TTL=5`, default).

## 1. Booking storm: N patients, one slot, same instant (`booking-storm.js`)
Every virtual user waits for the same start time, then sends one
`POST /api/bookings/holds` (real HTTP: session, validation, idempotency key, strategy).

| Strategy | N | Won | Refused (409) | Other | hold latency med | p95 | max | file |
|---|---|---|---|---|---|---|---|---|
| pessimistic | 100 | 1 | 99 | 0 | 282.9 ms | 296.6 ms | 297.5 ms | storm-pessimistic-100.txt |
| optimistic | 100 | 1 | 99 | 0 | 158.8 ms | 217.1 ms | 222.9 ms | storm-optimistic-100.txt |
| constraint | 100 | 1 | 99 | 0 | 202.3 ms | 216.8 ms | 219.5 ms | storm-constraint-100.txt |
| serializable | 100 | 1 | 99 | 0 | 177.7 ms | 242.8 ms | 246.3 ms | storm-serializable-100.txt |
| pessimistic | 500 | 1 | 499 | 0 | 1.49 s | 1.54 s | 1.54 s | storm-pessimistic-500.txt |
| optimistic | 500 | 1 | 499 | 0 | 603.1 ms | 890.8 ms | 894.0 ms | storm-optimistic-500.txt |
| constraint | 500 | 1 | 499 | 0 | 732.7 ms | 892.1 ms | 895.6 ms | storm-constraint-500.txt |
| serializable | 500 | 1 | 499 | 0 | 729.3 ms | 811.3 ms | 818.0 ms | storm-serializable-500.txt |
| *after, 2 processes:* | | | | | | | | |
| pessimistic | 500 | 1 | 499 | 0 | 1.46 s | 1.59 s | 1.59 s | storm-after-wc2-pessimistic-500.txt |
| optimistic | 500 | 1 | 499 | 0 | 730.7 ms | 1.00 s | 1.02 s | storm-after-wc2-optimistic-500.txt |
| constraint | 500 | 1 | 499 | 0 | 925.4 ms | 1.18 s | 1.18 s | storm-after-wc2-constraint-500.txt |
| serializable | 500 | 1 | 499 | 0 | 750.2 ms | 952.8 ms | 958.5 ms | storm-after-wc2-serializable-500.txt |

**12 of 12 storms: exactly one winner, every other request a clean 409, zero
unexpected responses.** The database check afterwards found 0 slots with more
than one live claim. The k6 threshold `holds_won count==1` would have failed the run otherwise.

These latencies are higher than the M3 database-level benchmark (no HTTP,
sessions or idempotency there) and are dominated by 500 requests queuing for
10 pooled connections. Two API processes do **not** make one-slot storms
faster: every request still fights for the same row. Pessimistic is again the slowest.

## 2. Browsing (`browsing.js`): anonymous visitors, 40% search, 20% profile, 40% calendar
Each line: one 30 s run at a fixed arrival rate (after a 5 s ramp). "Achieved" =
requests completed per second; "dropped" = iterations k6 couldn't start because
all VUs were busy waiting (a sign of overload).

**Search (`GET /api/doctors`) latency, median / p95:**

| Target req/s | Before (1 process) | 2 processes | After (2 processes + search cache) |
|---|---|---|---|
| 1,000 | 2.8 / 8.7 ms | 2.9 / 7.6 ms | – |
| 1,500 | 4.7 / **296 ms** (348 dropped) | 4.5 / 30.8 ms (0 dropped) | 1.1 / 8.0 ms |
| 2,000 | **1.16 s / 1.87 s** (achieved 1,784; 6,028 dropped) | 14.3 / 415 ms (1,953; 1,550 dropped) | **1.8 / 13.4 ms** (1,995; 48 dropped) |
| 2,500 | 1.40 s / 1.68 s (2,003) | 986 ms / 1.47 s (2,146) | 2.5 / 30.5 ms (2,481) |
| 3,000 | 1.40 s / 1.53 s (2,122) | 1.23 s / 1.55 s (2,193) | **4.5 / 41.1 ms (2,969)** |
| 4,000 | – | – | 35.2 / 153 ms (3,691; 10,563 dropped; k6 at ~1 core) |

Files: `browse-wc1-*.txt`, `browse-wc2-*.txt`, `browse-final-wc2-*.txt`;
`browse-wc3-2000.txt` (3 processes ≈ 2: the machine, not the API, was the limit by then).

## 3. Mixed (`mixed.js`): 1,200 page views/s + 30 booking attempts/s for 60 s
Booking attempt = calendar → hold a random free slot → confirm (80%) or release (20%) → cancel 30% of confirmed.

| | Before (1 process) | 2 processes | 1 process + search cache | **After (2 + search cache)** |
|---|---|---|---|---|
| POST /holds med / p95 | 3.43 s / 3.89 s | 3.15 s / 3.57 s | 22.5 / 731 ms | **16.7 / 56.5 ms** |
| POST /confirm med / p95 | 4.12 s / 4.63 s | 3.77 s / 4.29 s | 27.7 / 861 ms | **20.8 / 63.3 ms** |
| GET /availability med / p95 | 1.37 s / 1.60 s | 1.26 s / 1.45 s | 6.2 / 304 ms | **4.1 / 20.5 ms** |
| GET /doctors med / p95 | 687 / 825 ms | 639 / 757 ms | 2.3 / 14.2 ms | **1.5 / 8.6 ms** |
| Achieved req/s (dropped) | 925 (14,827) | 975 (10,998) | 1,149 (359) | **1,173 (78)** |
| Bookings confirmed | 970 | 995 | 1,110 | 1,122 |
| Unexpected responses | 0 | 0 | 0 | 0 |
| Postgres CPU (avg, 100 = 1 core) | 143 | 155 | 62 | 58 |
| Slots taken twice (DB check) | 0 | 0 | 0 | 0 |

Files: `mixed-wc1-1200-30*.txt`, `mixed-wc2-1200-30*.txt` (+ `.verify.txt`, `.pgstat.txt`, `cpu-mixed-*.txt`).

## Analysis: the bottlenecks, in the order they appeared

**Bottleneck 1 (browsing): one API process, one CPU core.** At 1,500–2,000
req/s the database-backed endpoints (search, profile) went from milliseconds
to over a second, while cached calendar reads stayed fast. Evidence:
- The API process sat at ~90–96% of one core (`cpu-browse-wc1-*.txt`). Node runs our JavaScript on one thread.
- An in-process probe showed queries waiting up to 0.6–0.8 s **for a pooled connection** (`probe-2000rps.txt`).
- Tripling the pool to 30 made it **worse** (median 909 ms vs 59 ms in that pair of runs): more work in flight in the same busy process. The pool was a symptom.
- A CPU profile (`cpu-profile-1500rps-single-process.txt`) showed the time spread over Express, socket writes, GC, Zod and Kysely: no single hot function to optimise away.
- A 2-process trial removed most of the queue.

*Fix:* `apps/api/src/cluster.ts` runs `WEB_CONCURRENCY` copies of the API
(node:cluster), restarts crashed ones, and forwards SIGTERM for graceful
shutdown. The Concurrency Lab's "one run per slot" lock moved from process
memory to a Postgres advisory lock so it holds across processes. Default stays
1 process (small hosting plans have under one CPU). Also: the two route-level
Zod schemas that were rebuilt on every request are now built once (measured
separately: 21.8 µs vs 0.3 µs per parse; real but small).

**Bottleneck 2 (mixed): Postgres CPU, mostly the doctor search.** With
bookings every second, both setups took ~4 s per write: Postgres was at
~1.5 cores and the machine was out of CPU. `pg_stat_statements`
(`pg-stat-statements-mixed.txt`): the doctor search was 30,830 calls and
87.8 s of execution in 60 s (47% of the listed total); calendar reads that
missed the cache were second. More API processes couldn't help (2 ≈ 1).

*Fix:* a 5-second, TTL-only cache for search answers
(`apps/api/src/cache/search-cache.ts`). No invalidation on purpose: the answer
covers every doctor, so any booking would wipe it. Safe because search is
only a hint; holding a slot always checks Postgres. Search queries dropped
from 30,830 to 170 per minute, Postgres CPU from ~1.5 to ~0.6 cores.

Both fixes were needed for the mixed result: search cache alone still had a
p95 of ~0.7–0.9 s for writes; adding the second process brought it to ~60 ms.

**Next limit (not fixed):** at ~3,700 req/s browsing, k6 itself used a full
core on this shared 4-vCPU box, so the load generator and the system under
test competed. Finding the real ceiling needs k6 on a separate machine.
Calendar cache hit rates are low under constant writes with only 8 doctors
(every write bumps that doctor's version); per-day invalidation would help
and is noted as future work. Not measured yet: the same tests on the hosted
deployment (M8).
