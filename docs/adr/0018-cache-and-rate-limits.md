# ADR 0018: Versioned cache-aside for availability; sliding-window rate limits in Redis

**Status:** Accepted (M5)

## Context

The availability calendar is the most-read endpoint and runs the heaviest
read query (every slot of a day with hold and appointment checks). Login and
booking need protection from guessing and hoarding. Redis is already running.
The core rule stays: two patients must never get the same slot.

## Decision

**Cache**

- Cache-aside on `GET /api/doctors/:id/availability`, key per (doctor, date), TTL 30 s.
- Invalidate by **bumping a per-doctor version** that is part of the key (and a
  global version for the nightly slot generation). Never update cached values.
- The cache is display-only: holds always go to Postgres and its constraints.
- Redis errors or > 200 ms → read Postgres (fail open). `AVAILABILITY_CACHE=off` kill switch.

**Rate limits**

- Sliding-window log in a Redis sorted set, one Lua script per check (atomic).
- Login per IP (20/15 min) and per email (10/15 min); signup per IP (10/h);
  booking and waitlist writes per patient (30/min). 429 with `Retry-After`.
- Fail open if Redis is down. Trust exactly `TRUST_PROXY_HOPS` proxies for the client IP.

## Alternatives considered

- **Delete keys on write** (`DEL avail:<doctor>:<date>`): must know every
  affected date (a schedule change touches 14 days), and a slow reader can put
  stale data back right after the DEL (the cache-aside race) for a full TTL.
- **Write-through** (update the cached value on every write): duplicates the
  availability logic in every write path; one forgotten path = wrong board.
- **Only TTL, no invalidation:** simple, but a just-booked slot shows free for
  up to 30 s; users then hit 409s. Rejected as poor UX.
- **In-process memory cache:** no Redis hop, but each API server has its own
  stale copy and invalidation can't reach the others.
- **Fixed-window counter (INCR + EXPIRE):** cheaper, but allows 2× the limit
  across a window boundary. **Token bucket:** smoother, slightly harder to
  explain; the sliding log is exact and our limits are small.
- **express-rate-limit + Redis store:** fine, but a dependency for ~40 lines,
  and writing the Lua shows the atomicity point directly.
- **Fail closed on Redis outage:** stronger brute-force protection, but every
  login and booking would fail while Redis is down. For a demo clinic app,
  availability wins; a bank would choose the opposite.

## Consequences

- Measured: 3× read throughput at 99.9% hit rate; 94.9% with 20 writes/s
  (`bench/results/2026-12-10-availability-cache.md`).
- Each write wipes all of one doctor's cached days: some extra misses.
- Cache counters are per process; a fleet-wide hit rate needs summing (M8 monitoring).
- During a Redis outage there is no rate limiting.

## Interview explanation

"Availability is cache-aside in Redis with a 30-second TTL, and I invalidate by
bumping a per-doctor version that's part of the key. That wipes every date in
one command and stops a slow reader from writing stale data back. The cache is
only for display, so the worst case is a 409 when you try to hold, never a
double booking. Rate limits are a sliding window in a Lua script, so the check
and the increment are atomic."
