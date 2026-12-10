# Concurrency: how MediSlot prevents double booking

> The core promise: **two patients must never receive the same slot**, even
> when hundreds try at the same moment.

## The problem in one picture

```mermaid
sequenceDiagram
    participant A as Patient A
    participant B as Patient B
    participant DB as Postgres
    A->>DB: SELECT slot 10:15 → free
    B->>DB: SELECT slot 10:15 → free
    A->>DB: INSERT hold for A
    B->>DB: INSERT hold for B
    Note over DB: Naive code: both "succeed" → double booking
```

"Check, then act" is a race: both requests check before either acts. Every
strategy below closes that gap in a different way.

## Defence in depth

1. **A strategy** decides who wins the contested step: _claiming_ the slot
   (a 5-minute hold). All four sit behind one interface:
   `claimSlot(db, { slotId, patientId }) → ok | unavailable | conflict | not_found`
   (`apps/api/src/booking/strategies/`).
2. **Database constraints** make a second winner impossible even if a strategy has a bug:
   - `slot_holds_one_active_per_slot`: `UNIQUE (slot_id) WHERE released_at IS NULL`
   - `appointments_one_booked_per_slot`: `UNIQUE (slot_id) WHERE status = 'booked'`
   - `slots_no_overlap`: `EXCLUDE` overlapping slots per doctor
3. **Expiry lives in Postgres** (`slot_holds.expires_at`, compared with the DB's
   `now()`). A hold past its time is free even if no cleanup job ever runs.

This layering was tested for real: the first pessimistic version had a bug
(below) and the unique index stopped it from creating a second hold.

## The four strategies

### 1. Pessimistic locking (`SELECT … FOR UPDATE`)

_Clinic analogy: the receptionist covers the register line with her hand while
writing; others wait, then see it's taken._

```sql
BEGIN;
SELECT id FROM slots WHERE id = $1 FOR UPDATE;   -- wait here for the lock
SELECT … state of the slot …;                     -- fresh read, after the lock
-- if free: UPDATE slots SET status='held'…; INSERT INTO slot_holds …
COMMIT;                                           -- lock released
```

- Correct by construction; easy to reason about.
- Every request for a hot slot runs **one at a time**, and waiting requests
  hold a DB connection while they wait.

**The bug we hit (and the lesson).** The first version did the lock and the
state check in _one_ statement:
`SELECT …, EXISTS(active hold) … FROM slots … FOR UPDATE`.
In READ COMMITTED, when `FOR UPDATE` waits for another transaction, Postgres
re-reads the **locked row** after that transaction commits, but the
`EXISTS` subquery still uses the snapshot from **before** the wait, so it
missed the winner's new hold. The 30-way concurrency test failed with a unique
violation from `slot_holds_one_active_per_slot`: the safety net worked. Fix:
lock in one statement, read in the next (which takes a fresh snapshot).

### 2. Optimistic locking (version column)

_Clinic analogy: "accept my form only if the page is still revision 7"._

```sql
BEGIN;
SELECT status, version, … FROM slots WHERE id = $1;            -- no lock
UPDATE slots SET status='held', version = version + 1
 WHERE id = $1 AND version = $read_version;                     -- 0 rows → lost
INSERT INTO slot_holds …;
COMMIT;
```

- No waiting while reading. Concurrent UPDATEs of the same row still queue
  briefly, and Postgres re-checks `version = $read` after the first commits,
  so exactly one matches.
- Losers get a clear `conflict`; no retry (someone else has the slot now).

### 3. Unique constraint decides

_Clinic analogy: one box per slot in the register; the second writer finds it filled._

```sql
BEGIN;
UPDATE slot_holds SET released_at = now() WHERE slot_id=$1 AND expires_at <= now() AND released_at IS NULL;
INSERT INTO slot_holds … SELECT … WHERE slot is future, not booked;   -- 23505 → lost
UPDATE slots SET status='held' …;
COMMIT;
```

- Least application logic: the partial unique index is the arbiter. A second
  concurrent INSERT waits for the first transaction, then fails with `23505`.
- Every loser does an insert + rollback; it can't tell "already taken" from
  "lost a race" (always `conflict`).

### 4. SERIALIZABLE with retries

_Clinic analogy: everyone works on a photocopy; if the results couldn't have
happened one-at-a-time, your copy is torn up and you start again._

```sql
BEGIN ISOLATION LEVEL SERIALIZABLE;
SELECT … state …;  -- plain read, no lock
UPDATE slots …; INSERT INTO slot_holds …;
COMMIT;            -- may fail with 40001 → retry the whole transaction (max 5, backoff + jitter)
```

- Code looks naive; Postgres's Serializable Snapshot Isolation detects the
  dangerous pattern and aborts one transaction.
- Needs retry logic; aborted work grows with transaction size and contention.

## Benchmark: one-slot storm (load-test traffic)

Full record with command, machine, config and raw output:
[`bench/results/2026-12-10-booking-strategies.md`](../bench/results/2026-12-10-booking-strategies.md).
Database level (no HTTP), pool 20, 4 vCPU container, Postgres on the same machine,
median of 5 rounds.

| Strategy     | N = 100 wall | N = 500 wall | N = 500 req/s | N = 500 p95 | Success | Errors | Extra attempts (N = 500) |
| ------------ | ------------ | ------------ | ------------- | ----------- | ------- | ------ | ------------------------ |
| Pessimistic  | 99.1 ms      | 423.6 ms     | 1,180         | 404.9 ms    | 1       | 0      | 0                        |
| Optimistic   | 23.8 ms      | 76.1 ms      | 6,573         | 72.9 ms     | 1       | 0      | 0                        |
| Constraint   | 33.4 ms      | 142.4 ms     | 3,511         | 137.3 ms    | 1       | 0      | 0                        |
| Serializable | 27.0 ms      | 78.0 ms      | 6,410         | 74.3 ms     | 1       | 0      | 19 retries               |

Every one of the 40 recorded storms: exactly one success, zero double bookings.

### Over real HTTP with k6 (M7)

The same storm through the whole API (session lookup, validation, idempotency
key, strategy), 100 or 500 k6 virtual users firing at the same instant.
Record: [`bench/results/2026-12-10-k6-load-tests.md`](../bench/results/2026-12-10-k6-load-tests.md).

| Strategy     | N = 100 hold p95 | N = 500 hold median | N = 500 hold p95 | Won / refused (N = 500) |
| ------------ | ---------------- | ------------------- | ---------------- | ----------------------- |
| Pessimistic  | 296.6 ms         | 1.49 s              | 1.54 s           | 1 / 499                 |
| Optimistic   | 217.1 ms         | 603.1 ms            | 890.8 ms         | 1 / 499                 |
| Constraint   | 216.8 ms         | 732.7 ms            | 892.1 ms         | 1 / 499                 |
| Serializable | 242.8 ms         | 729.3 ms            | 811.3 ms         | 1 / 499                 |

12 of 12 HTTP storms (including 4 with two API processes): one winner, 0
unexpected responses, 0 slots taken twice in the database afterwards. Running
the API as two processes did not speed up a one-slot storm: every request
still contends for the same row.

## Failure scenarios

| Scenario                                                | What happens                                                           |
| ------------------------------------------------------- | ---------------------------------------------------------------------- |
| Two patients click the same slot                        | Strategy picks one; the other gets `409 SLOT_UNAVAILABLE`              |
| Strategy bug lets two through                           | Unique index rejects the second hold (`23505`) → 409                   |
| Patient never confirms                                  | Hold expires after 5 min (DB time); slot is bookable again immediately |
| Cleanup job down / Redis down                           | No effect on correctness: expiry is checked in SQL                     |
| Patient retries confirm after timeout                   | Idempotency key replays the first response; no second appointment      |
| Confirm after hold expired                              | `410 HOLD_EXPIRED`                                                     |
| Two patients swap slots via reschedule at the same time | Both slots locked in id order (no deadlock); both get 409              |
| Reschedule target taken                                 | Whole transaction rolls back; original appointment kept                |
| Crash mid-transaction                                   | Postgres rolls back; nothing half-written                              |

## Final selection

**Default: optimistic** (`BOOKING_STRATEGY=optimistic`), see
[ADR 0015](adr/0015-default-booking-strategy.md). The other three stay
selectable for the Concurrency Lab (M6, `POST /api/lab/runs`, see ADR 0019) and future comparisons.
