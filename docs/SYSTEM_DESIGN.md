# MediSlot System Design

How MediSlot meets its one hard rule, what it assumes, how it fails, and how
it would grow. Component details: [ARCHITECTURE.md](ARCHITECTURE.md);
locking strategies: [CONCURRENCY.md](CONCURRENCY.md); measured numbers: [BENCHMARKS.md](BENCHMARKS.md).

> **The rule:** two patients must never receive the same appointment slot,
> even when hundreds of people try to book it at the same moment.

## 1. Requirements

**Functional**

- Patients: sign up, search doctors (specialty, clinic, date), see next free
  slots, hold a slot for 5 minutes, confirm, cancel, reschedule atomically,
  join a waitlist for a full day and accept a time-limited offer.
- Doctors: weekly hours, leave and holidays, slot length, daily list.
- Clinic admins: clinic details, doctors, all bookings, failed background jobs.
- Reminders 24 h and 1 h before; daily slot generation 14 days ahead.

**Non-functional**

|                    | Target                                 | How                                                                                                |
| ------------------ | -------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Correctness        | Zero double bookings, ever             | Postgres partial unique indexes + transactions; every strategy is a second line, not the only line |
| Duplicate requests | A retried click never books twice      | Idempotency keys stored in Postgres                                                                |
| Latency            | Browsing fast under load               | Redis caches for reads only; see BENCHMARKS.md                                                     |
| Availability       | Degrade, don't stop, when helpers fail | Cache and rate limits fail open; jobs have SQL safety nets                                         |
| Time               | Correct across timezones and DST       | UTC `timestamptz`, clinic-local schedules converted in SQL                                         |
| Privacy (demo)     | No real health data                    | Fake `@example.com` data, banner on every page, nightly and on-demand reset                        |

## 2. Assumptions

- One region; clinics are in India (default `Asia/Kolkata`), so a single
  Postgres primary is close to every user.
- Reads (search, calendars) far outnumber writes (holds, confirms).
- Contention is extreme but **narrow**: many people want the same few slots
  (a popular doctor's next morning), not all slots at once.
- A slot belongs to exactly one doctor and one clinic; one patient per slot.
- A 5-minute hold is long enough to check out and short enough not to hoard.
- Notifications may be late by minutes; bookings may not be wrong by one.

## 3. Consistency guarantees

| Data                             | Guarantee                                                             | Mechanism                                                                                                                                                                         |
| -------------------------------- | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Slot ownership (hold / booking)  | **Strong**: at most one live hold and one booked appointment per slot | `slot_holds_one_active_per_slot` and `appointments_one_booked_per_slot` partial unique indexes; the chosen strategy (default optimistic) decides who wins before the index has to |
| Hold expiry                      | Strong, time from the **database clock**                              | `expires_at > now()` in every query; the expiry job only tidies up                                                                                                                |
| Reschedule                       | Atomic                                                                | One transaction: claim new slot, release old; locks taken in id order (no deadlock); any failure keeps the original                                                               |
| Waitlist offer                   | One acceptor                                                          | The offer _is_ a hold on the slot, so the same unique index applies                                                                                                               |
| Retried writes                   | Exactly-once effect                                                   | `(user_id, key)` row with a request hash: replay the stored response; `422` if the same key comes with a different body; `409` while the first is still running                   |
| Availability calendar            | Eventually consistent, ≤ 30 s, usually immediate                      | Cache-aside with per-doctor version keys bumped after every change                                                                                                                |
| Doctor search ("next free slot") | Eventually consistent, ≤ 5 s                                          | TTL-only cache; holding re-checks Postgres                                                                                                                                        |
| Reminders, waitlist promotion    | At-least-once, idempotent                                             | BullMQ retries + handlers re-read state + "sent" records                                                                                                                          |

The rule that makes this safe: **caches and queues never decide anything**.
They make reads fast and work timely; Postgres decides.

## 4. Failure modes

| Failure                               | What users see                                                                                                                          | Why it's safe                                                                                                                                                | Recovery                                                                                                                                                          |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Redis down**                        | Slower pages (cache misses go to Postgres); rate limits off; **logins and sessions fail** (sessions live in Redis); new jobs not queued | Bookings still decided in Postgres; expiry is SQL; enqueue failures are logged, never undo a booking; the minute sweep and hourly reminder re-queue catch up | Restart Redis; safety-net jobs re-create lost work. Upgrade path: sessions in Postgres or a Redis replica                                                         |
| **Worker down / crashed mid-job**     | Reminders and offers late                                                                                                               | Locked job's lock expires → BullMQ moves it back ("stalled") → another worker re-runs it; handlers are idempotent; holds expire by SQL anyway                | Platform restarts the worker; tested by killing a worker with SIGKILL mid-job                                                                                     |
| **API process crash**                 | One request fails                                                                                                                       | Transaction rolls back; cluster primary replaces the process                                                                                                 | Automatic                                                                                                                                                         |
| **Postgres primary down**             | Writes and most reads fail (`/ready` = 503)                                                                                             | Nothing half-written (transactions)                                                                                                                          | Managed failover to a standby. Synchronous replica = no lost commits; async = may lose the last moments, so after failover run the double-booking check (RUNBOOK) |
| **Postgres failover mid-request**     | Request errors; client may retry                                                                                                        | Retry carries the same idempotency key → no duplicate                                                                                                        | Client retry                                                                                                                                                      |
| **Duplicate click / network retry**   | Same answer as the first request                                                                                                        | Idempotency key                                                                                                                                              | —                                                                                                                                                                 |
| **Two tabs, same patient, same slot** | Second gets 409                                                                                                                         | Unique index                                                                                                                                                 | —                                                                                                                                                                 |
| **Clock skew between servers**        | None                                                                                                                                    | Every time decision uses Postgres `now()`                                                                                                                    | —                                                                                                                                                                 |
| **Job runs twice** (at-least-once)    | No duplicate email/SMS                                                                                                                  | Handlers check "already sent" rows                                                                                                                           | —                                                                                                                                                                 |
| **Cache serves stale calendar**       | A "free" slot returns 409 on hold                                                                                                       | Cache only displays                                                                                                                                          | Version bump on change; TTL                                                                                                                                       |
| **Thundering herd on one slot**       | 1 winner, everyone else a fast 409                                                                                                      | Measured: 500 simultaneous holds over HTTP, exactly 1 winner in 12/12 storms                                                                                 | —                                                                                                                                                                 |
| **Bot hoarding holds**                | Bot gets 429                                                                                                                            | 30 booking writes/min per patient; one active hold per slot                                                                                                  | Tighten limits, CAPTCHA                                                                                                                                           |
| **Free-plan quota exhausted** (demo)  | Redis or DB stops until month resets                                                                                                    | Same as Redis/DB down                                                                                                                                        | RUNBOOK                                                                                                                                                           |

## 5. Scaling and its limits

Measured on one 4-vCPU machine (load-test traffic): ~3,000 browsing req/s
at doctor-search p95 41 ms with 2 API processes and the search cache; mixed
load (1,200 views/s + 30 bookings/s) at hold p95 56.5 ms. Not measured yet: more
than one machine, the deployed free plan.

**What scales easily**

- **API:** stateless (sessions in Redis), so add processes (`WEB_CONCURRENCY`)
  or containers behind a load balancer. Watch total DB connections = instances × `DB_POOL_MAX`.
- **Worker:** add worker processes; BullMQ hands each job to one of them.
- **Reads:** Redis caches absorb most of them.

**Limits, in the order we'd hit them**

1. **Postgres CPU on reads** (hit in the k6 runs, fixed with the search cache). Next
   step: **read replicas** for search and calendars. Replicas lag, so
   anything a booking decision depends on must still read the primary.
   Fine for the same reason caching is: displays may be stale, decisions may not.
2. **Connection count:** many API instances × pool size. Fix: a pooler
   (PgBouncer) in _session_ mode, or move session-dependent pieces
   (timezone setting, Lab advisory lock) to transaction-level equivalents and use transaction pooling.
3. **Write throughput on one primary.** Bookings per second are tiny compared
   with reads, but a national platform could outgrow one machine. Fix:
   **shard by clinic**. Every booking touches exactly one doctor, and every
   doctor belongs to one clinic, so all rows a booking transaction needs
   (slots, holds, appointments, waitlist) live on the same shard: no
   cross-shard transactions. Patient accounts live in a global users
   service; "my appointments" fans out to the shards a patient has booked on
   (or a per-patient index updated asynchronously). Rebalancing moves whole clinics.
4. **Hot slot contention.** No amount of hardware makes 500 people share one
   chair; the answer is fast, cheap refusals (measured: optimistic and
   constraint strategies stay under 1 s p95 for 500 at once) and a waitlist.
5. **Redis** as a single node: sessions make it critical. Use a managed
   replica with failover, or move sessions to Postgres if Redis becomes the weak point.

## 6. How others solve similar problems

Based on public descriptions and how these products behave for users, not
on knowledge of their internal code.

| System                                                      | Inventory                                                             | Contention                                                                                  | Hold                                                            | What MediSlot borrows / does differently                                                                                                                                                                                                                       |
| ----------------------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Practo** (doctor booking, India)                          | Per-doctor time slots across many clinics                             | Low per slot, high overall; some doctors are very popular                                   | Short or none; often confirm directly                           | Same domain. MediSlot adds an explicit hold and a waitlist, and makes zero double booking a database guarantee you can demo                                                                                                                                    |
| **Calendly** (personal scheduling)                          | One person's calendar; availability computed from connected calendars | Very low (one host, few invitees); real risk is double booking against _external_ calendars | None; books on submit                                           | Same "compute availability, then insert" shape. MediSlot pre-generates slots as rows so a unique index can protect each one                                                                                                                                    |
| **Airline seats** (e.g. IRCTC, airline reservation systems) | Seats per flight/train in fare classes                                | Huge at release time (Tatkal rush on IRCTC)                                                 | PNR held until payment / ticketing deadline                     | Airlines often deliberately **overbook** (no-shows are predictable) and resolve at the gate; IRCTC queues logins under load and uses waitlist/RAC. MediSlot never overbooks (one patient per chair) but copies the hold + waitlist pattern                     |
| **Movie seats** (e.g. BookMyShow)                           | Specific seats per show                                               | Very high at release, on adjacent seats                                                     | Seat lock for a few minutes during payment, released on timeout | Closest match: MediSlot's 5-minute hold is the seat lock. Many such systems keep locks in Redis for speed; MediSlot keeps holds in Postgres so the same transaction and unique index that protect bookings protect holds too, at some cost in write throughput |

**Why Postgres-first instead of Redis locks?** A Redis lock + database write
is two systems that can disagree (lock expires while the write is slow; Redis
fails over and forgets the lock). With the hold in Postgres, the claim and
the constraint are one transaction. The measured cost was acceptable (see BENCHMARKS.md).

## 7. What we'd add with real users

- Payments with the hold as the payment window (and refunds on cancel).
- Doctors' own calendars (Google/Outlook) as an availability source, like Calendly.
- Audit log of every booking change; per-clinic admin permissions in more detail.
- A real email provider and SMS (paid: decision needed), with delivery tracking.
- Observability: structured logs, metrics (holds/s, 409 rate, job lag), alerts.
- A paid always-on API and a separate worker service (no cold starts).
