# ADR 0020: Run the API as several processes; cache doctor search for 5 seconds

**Status:** Accepted (M7)

## Context

k6 load tests (record: `bench/results/2026-12-10-k6-load-tests.md`) on one
4-vCPU machine showed two bottlenecks, in this order:

1. **Browsing:** at ~2,000 req/s the single API process used ~one full core and
   database-backed requests queued for pooled connections (search median
   1.16 s). A bigger pool (30) made it worse. A CPU profile showed no single hot spot.
2. **Mixed (browsing + bookings):** Postgres at ~1.5 cores; the doctor search
   was 47% of its execution time (30,830 calls/min). Writes took ~4 s.

The core rule (never two patients on one slot) lives in Postgres and is not
affected by either change.

## Decision

- **Cluster mode:** `apps/api/src/cluster.ts` forks `WEB_CONCURRENCY` copies of
  the API (node:cluster) sharing one port, restarts crashed copies, forwards
  SIGTERM. Default **1**. Per-process state that must be global moved out: the
  Concurrency Lab's run lock is now a Postgres advisory lock.
- **Search cache:** Redis, key = hash of normalised filters, `SEARCH_CACHE_TTL`
  (default 5 s), **TTL only, no invalidation**, fail open.
- `DB_POOL_MAX` becomes a setting (default 10).

## Alternatives considered

- **Bigger connection pool:** measured, made latency worse (more concurrent work in the same CPU-bound process).
- **Several containers behind a load balancer instead of node:cluster:** the
  right answer on real infrastructure with more than one machine; cluster mode
  gets the same effect inside one container and costs nothing extra. They combine.
- **Worker threads:** share memory but our work is request handling, which
  cluster parallelises with no code change.
- **Invalidate the search cache on every slot change:** under load that is
  many times a second, so the cache would never hit. TTL-only is simpler and was measured to remove 99% of search queries.
- **Make the search query faster (materialised "next free slot" table):** more
  moving parts and another thing to keep correct on every write; the cache got
  the measured result with ~60 lines.
- **Per-day calendar cache versions:** would raise availability hit rates under
  writes; future work, not the measured top cost.

## Consequences

- After both changes: browsing ~3,000 req/s at search p95 41 ms (was ~1,000–1,500
  before latency climbed); mixed-load hold p95 3.89 s → 56.5 ms; still 0 double bookings.
- Search can show a "next free slot" up to 5 s old. Holding it may then return 409, as with the calendar cache.
- N processes = N connection pools: N × `DB_POOL_MAX` must fit the database's connection limit.
- Memory grows ~N×. On hosting plans with less than one CPU, `WEB_CONCURRENCY=1`.
- Cluster mode does not speed up a one-slot storm (row contention, not CPU).

## Interview explanation

"Load testing showed one Node process pinned at one core while Postgres had
headroom, and a bigger pool made it worse, so I ran the API as several
processes with node:cluster and moved the one in-memory lock into Postgres.
Under mixed load the next limit was Postgres itself, and pg_stat_statements
showed half its time was the doctor search, so I cached search answers for
five seconds. That's safe because booking always re-checks the database."
