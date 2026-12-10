# ADR 0015: Optimistic locking is the default booking strategy

**Status:** Accepted (M3)

## Context

Four strategies are implemented behind one interface and all pass the same
concurrency tests (30 simultaneous claims → exactly one winner). The API needs
one default. Measurements: `bench/results/2026-12-10-booking-strategies.md`
(one-slot storm, database level, pool 20).

## Decision

`optimistic` (version column) is the default (`BOOKING_STRATEGY`). The unique
indexes remain as the safety net under every strategy.

## Why

|                                      | Pessimistic      | Optimistic  | Constraint                | Serializable           |
| ------------------------------------ | ---------------- | ----------- | ------------------------- | ---------------------- |
| N = 500 storm, median wall           | 423.6 ms         | **76.1 ms** | 142.4 ms                  | 78.0 ms                |
| Waiting requests hold DB connections | yes, all of them | briefly     | yes, until winner commits | briefly                |
| Needs retry logic                    | no               | no          | no                        | **yes**                |
| Tells "taken" from "lost race"       | yes              | yes         | no                        | yes                    |
| Cost grows with transaction size     | lock duration    | no          | no                        | aborted work + retries |

- Optimistic and serializable tied for fastest in the storm; optimistic needs
  no retry loop and its behaviour is local to one row, so it stays predictable
  as booking transactions grow (e.g. idempotency writes, waitlist checks).
- Pessimistic queues every request on one row lock and ties up pool
  connections, so a storm on one popular slot could slow everyone.

## Alternatives considered

- **Pessimistic**: simplest to explain, slowest under contention (see above).
- **Constraint only**: least code, but every loser does insert + rollback, and
  error-driven flow can't report _why_ a request lost.
- **Serializable**: equally fast here; rejected as default because correctness
  then depends on every code path retrying, and SSI aborts can hit unrelated
  transactions that touch the same rows.

## Consequences

- Every write to `slots` must bump `version`; all write paths do (`markSlotHeld`,
  confirm, cancel, reschedule, release).
- Under normal traffic (different slots), contention is rare and the version
  check almost always passes. **Not measured yet**: M7 will check this with k6.

## Interview explanation

"All four strategies are correct and backed by unique indexes. I measured a
500-request storm on one slot: optimistic finished in about 76 ms vs 424 ms for
FOR UPDATE, because losers just read and leave instead of queueing on a row
lock while holding a connection. Serializable was as fast but needs retry loops
everywhere, so I chose optimistic as the default."
