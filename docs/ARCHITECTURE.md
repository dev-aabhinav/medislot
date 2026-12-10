# MediSlot Architecture

> Status after **M9** (complete): schema with integrity constraints, auth and roles,
> schedules and timezone-correct slot generation, search, the full booking
> lifecycle (hold, confirm, cancel, atomic reschedule) with four interchangeable
> concurrency strategies and idempotency keys, and background jobs (hold
> expiry, reminders, waitlist promotion, daily slot generation) with retries,
> a failed-job list and graceful shutdown, plus a Redis availability cache and
> rate limits on login, signup and booking. **M6** adds the React frontend:
> patient, doctor and clinic admin dashboards and the Concurrency Lab.
> **M7** load-tests it with k6 and adds cluster mode and a search cache.
> **M8** adds the free-plan deployment, CI/CD and a nightly demo reset.
> **M9** adds the "Reset demo data" button and [SYSTEM_DESIGN.md](SYSTEM_DESIGN.md)
> (failure modes, scaling, comparisons).

## Components

```mermaid
flowchart LR
    B["Browser<br/>React + Vite"] -- "/api/* (cookie session)" --> API["API<br/>Express 5, Node 22"]
    API -- "SQL (transactions, locks, constraints)" --> PG[("PostgreSQL 16<br/>system of record")]
    API -- "sessions, availability cache, rate limits" --> R[("Redis")]
    API -- "enqueue jobs after commit" --> R
    W["Worker<br/>BullMQ"] -- "take jobs" --> R
    W -- "release holds, waitlist, reminders" --> PG
    W -- "email (Mailpit test inbox) / SMS (mock)" --> N["Notification providers"]
```

| Component  | Folder            | Role (clinic analogy)                                                                                |
| ---------- | ----------------- | ---------------------------------------------------------------------------------------------------- |
| Web app    | `apps/web`        | The waiting-room screen patients and doctors use                                                     |
| API        | `apps/api`        | The receptionist: checks who you are, reads and writes the register                                  |
| Worker     | `apps/worker`     | Assistants working through the to-do list on the wall                                                |
| Shared     | `packages/shared` | The printed form both receptionist and patient fill in                                               |
| PostgreSQL | managed service   | The register, written in pen: the truth                                                              |
| Redis      | managed service   | Visitor-badge book (sessions), to-do list (job queues), whiteboard (cache), door guard (rate limits) |

### API layout

```
apps/api/src/
  server.ts            start: env, pool, Redis, listen, graceful shutdown
  app.ts               build the Express app from injected dependencies
  config/env.ts        validated environment
  db/                  migrate.ts, types.ts (Kysely), database.ts, seed.ts
  lib/                 password (scrypt), sessions (Redis), errors, validate, health deps
  middleware/          auth (loadUser, requireAuth, requireRole), idempotency
  services/            slots.ts (generation), availability.ts ("bookable" SQL)
  booking/strategies/  pessimistic, optimistic, constraint, serializable
  booking/service.ts   confirm, release, cancel, reschedule
  waitlist/service.ts  join, promote, accept, expire, leave
  lab/service.ts       Concurrency Lab storms (strategies called directly) + DB check
  jobs/                queues, producer (API side), handlers, processors (used by apps/worker)
  notifications/       email (Mailpit / console), SMS (mock), notifier (send once per channel)
  routes/              health, auth, doctor, admin, catalog, bookings, waitlist, lab
  scripts/             migrate, seed, generate-slots, bench-*, prepare-e2e-db
```

## Key rules (hold from M0 onward)

- **Correctness lives in Postgres.** Constraints and transactions prevent
  double booking. Redis and jobs make things fast and timely, but a lost cache
  entry, a down Redis or a late job can never cause a double booking.
- **All instants are UTC** (`timestamptz`, connections forced to
  `timezone=UTC`). Weekly schedules are clinic-local wall-clock times;
  conversion happens in SQL with `AT TIME ZONE`. Display uses the viewer's zone
  (default `Asia/Kolkata`).
- **Time decisions use the database clock** (`now()`), never the app server's.
- **Config is validated at startup**; a bad value stops the process.
- **Graceful shutdown** in API and worker.

## Health checks

- `GET /api/health/live`: process is up (restart if it fails).
- `GET /api/health/ready`: Postgres `SELECT 1` and Redis `PING` in parallel,
  1 s timeout each; `503` naming the failed dependency (stop routing traffic).

## Database schema (M1)

```mermaid
erDiagram
    users ||--o| doctors : "has profile (role=doctor)"
    users ||--o| clinic_admins : "manages (role=clinic_admin)"
    clinics ||--o{ clinic_admins : ""
    clinics ||--o{ doctors : employs
    doctors ||--o{ weekly_schedules : "works (local time)"
    doctors ||--o{ schedule_exceptions : "leave / holiday"
    doctors ||--o{ slots : has
    slots ||--o{ slot_holds : "held by (5 min)"
    slots ||--o{ appointments : "booked as"
    users ||--o{ appointments : patient
    users ||--o{ slot_holds : patient
    doctors ||--o{ waitlist_entries : ""
    users ||--o{ waitlist_entries : patient
    users ||--o{ idempotency_keys : ""
```

| Table                      | Holds                                              | Rules enforced by Postgres                                                                 |
| -------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `users`                    | Everyone who can log in, one role each             | email unique and lower-case; role in (patient, doctor, clinic_admin)                       |
| `clinics`, `clinic_admins` | Clinics (with timezone) and which admin runs which | one clinic per admin                                                                       |
| `doctors`                  | Profile, specialty, fee in paise, slot length      | one profile per user; fee ≥ 0; slot 5–120 min                                              |
| `weekly_schedules`         | "Mon 09:00–13:00", clinic-local                    | `EXCLUDE`: no overlapping blocks per doctor and weekday                                    |
| `schedule_exceptions`      | Leave and holidays (UTC instants)                  | start < end                                                                                |
| `slots`                    | Concrete bookable times                            | `EXCLUDE`: no overlapping slots per doctor; `version` for optimistic locking               |
| `slot_holds`               | 5-minute holds with `expires_at`                   | **one unreleased hold per slot** (partial unique index)                                    |
| `appointments`             | Bookings                                           | **one `booked` appointment per slot** (partial unique index); `cancelled_at` iff cancelled |
| `waitlist_entries`         | Patients waiting for a doctor/day                  | one active entry per patient/doctor/day; one live offer per slot                           |
| `idempotency_keys`         | Saved responses for retried requests               | primary key (user, key)                                                                    |

Migrations: plain SQL in `db/migrations/`, applied by `npm run db:migrate`
(advisory lock, one transaction per file). See ADR 0013.

## Authentication and roles (M1)

```mermaid
sequenceDiagram
    participant B as Browser
    participant A as API
    participant R as Redis
    participant P as Postgres
    B->>A: POST /api/auth/login {email, password}
    A->>P: SELECT user by email
    A->>A: scrypt verify (dummy hash if no user)
    A->>R: SET session:sha256(token) {userId} EX 7d
    A-->>B: 200 + Set-Cookie medislot_session (HttpOnly, SameSite=Lax)
    B->>A: GET /api/admin/clinic (cookie)
    A->>R: GET session:sha256(token)
    A->>P: SELECT user by id (fresh role)
    A->>A: requireRole('clinic_admin') → 403 if not
    A-->>B: 200 clinic
```

- Public signup always creates a **patient**.
- User and role are re-read from Postgres each request (role changes apply
  immediately); logout deletes the Redis key (instant revocation).
- `401` = not logged in; `403` = wrong role.

## Schedules and slot generation (M2)

```mermaid
flowchart LR
    W["weekly_schedules<br/>Mon 09:00-13:00 (clinic local)"] --> G
    E["schedule_exceptions<br/>leave / holidays (UTC)"] --> G
    D["doctors.slot_duration_minutes"] --> G
    G["generateSlots: one INSERT … SELECT<br/>(date + time) AT TIME ZONE clinic.tz<br/>ON CONFLICT DO NOTHING"] --> S[("slots<br/>UTC instants")]
    S --> A["GET /api/doctors/:id/availability"]
    S --> Q["GET /api/doctors (next free slot)"]
```

- Slots are generated `SLOT_HORIZON_DAYS` (14) ahead by the seed,
  `npm run slots:generate`, and after every schedule/leave change
  (`rebuildFutureSlots`: lock doctor row, delete unused future slots,
  regenerate, report bookings outside the new schedule). M4 adds a nightly job.
- Generation is idempotent (`ON CONFLICT DO NOTHING` + no-overlap constraint)
  and DST-correct (see ADR 0014).
- **Bookable** is defined once (`services/availability.ts`): future, status
  `available` or `held`, no unexpired unreleased hold, no booked appointment.
- A "day" in search/availability is the **clinic-local** calendar day.

## Booking lifecycle (M3)

### Life of a booking

```mermaid
sequenceDiagram
    participant P as Patient
    participant API
    participant PG as Postgres
    P->>API: POST /api/bookings/holds {slotId} + Idempotency-Key
    API->>PG: INSERT idempotency key (or replay saved answer)
    API->>PG: strategy.claimSlot (default: optimistic version check)
    PG-->>API: hold, expires_at = now() + 5 min
    API-->>P: 201 {hold} (countdown starts)
    P->>API: POST /api/bookings/holds/:id/confirm + Idempotency-Key
    API->>PG: BEGIN; lock my hold; still active?
    API->>PG: INSERT appointment (unique: one booked per slot)
    API->>PG: release hold; slot status = booked; COMMIT
    API-->>P: 201 {appointment}
```

### Two patients, one slot (optimistic strategy)

```mermaid
sequenceDiagram
    participant A as Patient A
    participant B as Patient B
    participant PG as Postgres
    A->>PG: read slot (version 3, free)
    B->>PG: read slot (version 3, free)
    A->>PG: UPDATE … SET version=4 WHERE version=3 → 1 row
    B->>PG: UPDATE … WHERE version=3 → waits for A's row lock
    A->>PG: INSERT hold; COMMIT
    PG-->>B: re-check: version is now 4 → 0 rows
    B-->>B: 409 SLOT_UNAVAILABLE (conflict)
```

### Hold expiration

```mermaid
flowchart LR
    H["hold created<br/>expires_at = now() + 5 min"] -->|confirm in time| C[appointment booked]
    H -->|time passes| E["expires_at <= now()"]
    E --> F["slot counts as FREE immediately<br/>(SQL checks expires_at)"]
    F -->|next claim| R["expired hold released inside<br/>the claiming transaction"]
    E -->|"expire-hold job (delayed 5 min)"| T["released_at set, slot back to available"]
    E -->|"every-minute sweep (if the job was lost)"| T
    T --> P["promote job: offer the slot to the waitlist"]
```

### Slot states

```mermaid
stateDiagram-v2
    [*] --> available: generated
    available --> held: claimSlot (5-min hold)
    held --> available: released / expired (job or sweep)
    held --> held: expired hold taken over by another patient
    available --> held: waitlist offer (15-min hold for the first patient waiting)
    held --> booked: confirm
    booked --> available: cancel / rescheduled away
```

`status` is a fast hint for the strategies; the source of truth is the hold
and appointment rows, guarded by unique indexes.

### Appointment states

```mermaid
stateDiagram-v2
    [*] --> booked: confirm hold
    booked --> cancelled: cancel
    booked --> cancelled: rescheduled (new row has rescheduled_from_id)
    booked --> completed: after the visit (later)
    booked --> no_show: (later)
```

### Concurrency strategies

Four strategies behind `claimSlot`: pessimistic (`FOR UPDATE`), optimistic
(version column), constraint (unique index decides), serializable (with
retries). Default **optimistic** (ADR 0015). Details, benchmark and failure
scenarios: [CONCURRENCY.md](CONCURRENCY.md).

Confirm, cancel and reschedule act on one patient's own rows and use plain
row locks. Reschedule locks both slots **in id order** to avoid deadlocks and
runs in one transaction: if the new slot can't be taken, the old appointment stays.

### Idempotency

State-changing booking routes require an `Idempotency-Key` header. The
`(user_id, key)` row is inserted first (`ON CONFLICT DO NOTHING`); the response
is stored before it is sent; retries replay it; a concurrent duplicate gets
`409 REQUEST_IN_PROGRESS`; a key reused with a different body gets `422`.
5xx responses delete the key so a retry runs again.

## Background jobs (M4)

Clinic analogy: the queues are to-do lists pinned on the reception wall; the
worker is the assistant working through them. The API pins a card **after**
its database transaction commits; the worker re-reads Postgres before acting.

| Queue           | Job                      | When                                       | What it does                                                         |
| --------------- | ------------------------ | ------------------------------------------ | -------------------------------------------------------------------- |
| `holds`         | `expire-hold`            | delayed until the hold expires             | release the hold, slot → available, queue `promote`                  |
| `notifications` | `appointment-reminder`   | delayed until 24 h and 1 h before          | email + SMS (mock) unless cancelled; once per channel                |
| `notifications` | `waitlist-offer`         | right after an offer is made               | tell the patient a slot is reserved for 15 minutes                   |
| `waitlist`      | `promote`                | a slot was freed (cancel, release, expiry) | offer it to the first patient waiting for that doctor and day        |
| `waitlist`      | `expire-offer`           | delayed until the offer expires            | close the offer, free the slot, queue `promote` for the next patient |
| `maintenance`   | `sweep-expired`          | every minute                               | safety net: release every expired hold and offer                     |
| `maintenance`   | `schedule-reminders`     | hourly at :05                              | re-queue reminders lost while Redis was down                         |
| `maintenance`   | `generate-slots`         | 00:30 Asia/Kolkata daily                   | keep slots `SLOT_HORIZON_DAYS` ahead (idempotent)                    |
| `maintenance`   | `purge-idempotency-keys` | 03:00 Asia/Kolkata daily                   | delete keys older than 24 h                                          |

**Reliability rules** (ADR 0016):

- **Correctness never waits for a job.** Holds and offers expire by their
  `expires_at` column in every query; jobs only tidy up and move things along.
- **At least once, so every handler is idempotent.** A job carries only ids;
  the handler locks and re-reads the row and does nothing if the work is done.
  Custom job ids (`reminder_1h-<appointment id>`) stop duplicates being queued.
- **Notifications are recorded per channel** in `notification_log` (unique
  index), so a retry after an SMS failure doesn't resend the email.
- **Retries:** 5 attempts, exponential backoff 1 s, 2 s, 4 s, 8 s. Errors that
  retrying can't fix (unknown job name) use `UnrecoverableError` and fail at once.
- **Failed jobs** stay 14 days: `GET /api/admin/failed-jobs`, retry with
  `POST /api/admin/failed-jobs/:queue/:id/retry`.
- **Worker crash:** a running job holds a lock in Redis that the worker keeps
  renewing. If the process dies, another worker's stalled-job check puts the
  job back in the queue (tested with `SIGKILL`). A job that stalls twice fails.
- **Graceful shutdown:** on SIGTERM the worker stops taking jobs and waits for
  running ones (up to 30 s).
- **Enqueue failures** (Redis down) are logged, never undo a booking; the
  sweep and the hourly reminder job repair what was missed. Known gap: a
  transactional outbox would close it fully; see ADR 0016.

### Reminder job

```mermaid
sequenceDiagram
    participant API
    participant R as Redis (notifications queue)
    participant W as Worker
    participant PG as Postgres
    participant N as Email / SMS
    API->>PG: confirm hold (COMMIT)
    API->>R: add reminder_24h, reminder_1h (delayed, fixed job ids)
    Note over R: waits until 24 h / 1 h before
    R->>W: job (appointmentId, kind)
    W->>PG: appointment still booked and upcoming?
    alt cancelled or past
        W-->>R: done (skipped)
    else booked
        W->>PG: already sent on this channel? (notification_log)
        W->>N: send
        W->>PG: record send (unique per appointment, kind, channel)
        W-->>R: done
    end
    Note over W,R: a throw = failed attempt, retried with backoff
```

### Waitlist promotion

```mermaid
sequenceDiagram
    participant P3 as Patient 3
    participant API
    participant R as Redis
    participant W as Worker
    participant PG as Postgres
    participant P1 as Patient 1 (first in line)
    P3->>API: cancel appointment
    API->>PG: cancel, slot available (COMMIT)
    API->>R: promote(slotId)
    R->>W: promote
    W->>PG: lock slot, still free? first waiting entry (FOR UPDATE SKIP LOCKED)
    W->>PG: insert 15-min hold for P1, entry offered (COMMIT)
    W->>R: waitlist-offer (now), expire-offer (in 15 min)
    R->>W: waitlist-offer
    W->>P1: "a slot is reserved for you"
    alt P1 accepts in time
        P1->>API: POST /api/waitlist/:id/accept
        API->>PG: confirm the hold → appointment, entry accepted
    else 15 minutes pass
        R->>W: expire-offer
        W->>PG: entry expired, release hold, slot available
        W->>R: promote(slotId) → next patient
    end
```

Why an offer is a **hold**: every existing double-booking guard (the partial
unique index on active holds, `bookableSlot`, all four strategies) already
treats the slot as taken, so no new locking rules were needed.

### Waitlist entry states

```mermaid
stateDiagram-v2
    [*] --> waiting: join (day is full)
    waiting --> offered: promote (slot freed)
    offered --> accepted: accept within 15 min
    offered --> expired: 15 min pass → next patient
    offered --> cancelled: patient leaves / releases the hold
    waiting --> cancelled: patient leaves
```

## Availability cache (M5)

Clinic analogy: the **whiteboard** by the entrance listing free chairs.
Quicker to read than the register; wiped for a doctor whenever their part of
the register changes. Booking never trusts the whiteboard (ADR 0018).

- **What:** `GET /api/doctors/:id/availability?date=` (the calendar view).
  Response header `X-Cache: HIT | MISS`.
- **Pattern:** cache-aside. Miss → query Postgres → store with **TTL 30 s**.
- **Keys:**

  | Key                                            | Value                                    |
  | ---------------------------------------------- | ---------------------------------------- |
  | `avail:v1:<global>:<doctor>:<doctorId>:<date>` | JSON `{ timezone, slots[] }`, TTL 30 s   |
  | `avail:ver:doctor:<doctorId>`                  | doctor version (INCR to invalidate), 7 d |
  | `avail:ver:all`                                | global version (nightly slot generation) |

- **Invalidation = bump a version**, never update the value:

  | Event                                                    | Bumps         |
  | -------------------------------------------------------- | ------------- |
  | hold, confirm, release, cancel, reschedule (both slots)  | slot's doctor |
  | waitlist accept / leave with an offer                    | slot's doctor |
  | doctor edits weekly schedule, adds/removes leave         | that doctor   |
  | jobs: hold expiry, sweep, waitlist promote, offer expiry | slot's doctor |
  | job: nightly slot generation (if it added slots)         | global        |

- **Why versions:** one INCR wipes every date of a doctor; and a slow reader
  that loaded old data before a write stores it under the old version, which
  nobody reads, so the cache-aside race can't serve stale data (tested).
- **Failure:** Redis slow (> 200 ms) or down → read from Postgres; errors counted.
- **Kill switch:** `AVAILABILITY_CACHE=off`. **Stats:** `GET /api/admin/cache-stats`.

```mermaid
sequenceDiagram
    participant C as Client
    participant API
    participant R as Redis
    participant PG as Postgres
    C->>API: GET availability (doctor, date)
    API->>R: MGET global + doctor version
    API->>R: GET avail:v1:g:d:doctor:date
    alt HIT
        R-->>API: cached JSON
    else MISS
        API->>PG: availability query
        API->>R: SET key value EX 30
    end
    API-->>C: 200 (X-Cache)
    Note over API,R: any slot change for that doctor → INCR avail:ver:doctor:<id>
```

Measured (same machine, load-test traffic): read-only 1,414 → 4,262 req/s,
p50 21.7 → 6.8 ms; with 20 writes/s, 94.9% hit rate
([record](../bench/results/2026-12-10-availability-cache.md)).

## Rate limiting (M5)

Clinic analogy: the guard at the door. Sliding-window log per key in a Redis
sorted set, one atomic Lua script (no check-then-act race between requests).

| Route                       | Key                 | Limit       |
| --------------------------- | ------------------- | ----------- |
| `POST /api/auth/login`      | client IP           | 20 / 15 min |
| `POST /api/auth/login`      | email (lower-cased) | 10 / 15 min |
| `POST /api/auth/signup`     | client IP           | 10 / hour   |
| booking and waitlist writes | patient id (shared) | 30 / minute |

Over the limit → `429 RATE_LIMITED` with `Retry-After` (seconds); every limited
response carries `RateLimit-Limit` and `RateLimit-Remaining`. Redis down →
**fail open** (requests allowed, logged). Client IP comes from
`X-Forwarded-For` only through `TRUST_PROXY_HOPS` trusted proxies, so a fake
header can't dodge the per-IP limit.

## Frontend (M6)

React 19 single-page app, built by Vite, styled with Tailwind. Clinic analogy:
the screens at the front desk; they only show and ask, the receptionist (API)
decides.

```
apps/web/src/
  main.tsx, App.tsx    entry; every route and who may see it
  lib/                 api.ts (the only fetch), format.ts (dates, money, timezones),
                       countdown.ts, use-async.ts, use-idempotent.ts, form.ts, lab-stream.ts
  auth/                AuthProvider (who is logged in) + RequireRole guard
  components/          Layout (demo banner, role menu), ui (buttons, fields, states),
                       DateStrip, SlotGrid, HoldPanel, ApiStatus
  pages/               Home, Login, Signup, NotFound
    patient/           DoctorSearch, DoctorDetail (calendar, hold, confirm, waitlist), Appointments
    doctor/            DoctorDay, WeeklySchedule, Leave
    admin/             ClinicOverview (+ bookings, cache stats), Doctors, FailedJobs
    lab/               ConcurrencyLab
```

| Route                                          | Who                     | What                                                                                |
| ---------------------------------------------- | ----------------------- | ----------------------------------------------------------------------------------- |
| `/`, `/doctors`                                | anyone                  | landing, search (filters live in the URL)                                           |
| `/doctors/:id`                                 | anyone; patient to book | 14-day calendar, 5-min hold with countdown, waitlist when full, `?reschedule=` mode |
| `/appointments`                                | patient                 | upcoming, cancel, reschedule, waitlist offers                                       |
| `/doctor`, `/doctor/schedule`, `/doctor/leave` | doctor                  | day list, weekly hours, leave                                                       |
| `/admin`, `/admin/doctors`, `/admin/jobs`      | clinic admin            | clinic + bookings + cache, doctors, failed jobs                                     |
| `/lab`                                         | logged in               | Concurrency Lab                                                                     |

Rules the frontend follows:

- **Same origin.** The browser only calls `/api/...` on its own host; Vite (dev)
  and the frontend host (M8) forward it to the API. The session cookie is
  HttpOnly and SameSite=Lax, so no CORS and no token in JavaScript.
- **The server decides.** Route guards and form checks are for the user's
  convenience; the API checks roles and validates every body again with the
  same Zod schemas from `packages/shared`.
- **Times:** the API sends UTC; the browser formats in the clinic's timezone
  (calendars, doctor and admin views) or the user's (their own lists).
- **Idempotency keys** on every booking write. A key is reused only when the
  first try's outcome is unknown (network error or 5xx), so a retry can't book twice.
- **Every screen has loading, error (with retry) and empty states**; old
  requests are aborted when filters change, so a slow answer can't overwrite a newer one.

### Concurrency Lab

```mermaid
sequenceDiagram
    participant B as Browser (/lab)
    participant API as API (lab route)
    participant PG as PostgreSQL
    B->>API: POST /api/lab/runs {slotId, strategy, requests}
    API->>PG: slot free? (else 409 SLOT_NOT_FREE)
    loop each strategy
        API-->>B: {"type":"start"}
        par N claims at once (pool of 10 connections)
            API->>PG: claimSlot(strategy) for load-test patient i
        end
        API-->>B: {"type":"progress"} every 50 ms
        API->>PG: count active holds + appointments on the slot
        API-->>B: {"type":"result", doubleBookings: 0}
        API->>PG: release lab holds, free the slot
    end
    API-->>B: {"type":"done"}
```

The claims run inside the API process with the same strategy functions the
booking route uses (not through HTTP), so the numbers measure the locking
strategy, not the network or rate limiter. The "zero double bookings" verdict
comes from a database count after each storm, not from the app's own tally.

### Browser tests

`npm run e2e` (Playwright) starts the API on port 4100 against its own
`<db>_e2e` database (re-seeded each run) and Redis database 1, plus Vite on
5174, then clicks through booking, holds seen by a second patient, doctor and
admin dashboards, a 100-request Lab run, and phone-sized layouts. CI runs it
as its own job.

## Load testing and scaling (M7)

k6 scripts in `bench/k6/` (booking storm, browsing, mixed); results and the
full analysis in [`bench/results/2026-12-10-k6-load-tests.md`](../bench/results/2026-12-10-k6-load-tests.md).

**Cluster mode.** `apps/api/src/cluster.ts` is the entry point (Docker CMD,
`npm start`). With `WEB_CONCURRENCY=N` it forks N copies of `server.ts` that
share port 4000; the primary only supervises (replaces a crashed process, gives
up after 5 crashes a minute, forwards SIGTERM so each copy shuts down
gracefully). Default 1. Why: one Node process runs JavaScript on one core;
that was the first bottleneck measured.

What changes with several processes, and how it's handled:

| Per-process thing                    | With N processes                                                                      |
| ------------------------------------ | ------------------------------------------------------------------------------------- |
| Concurrency Lab "one run per slot"   | Postgres advisory lock on the slot (`pg_try_advisory_lock`), shared by all processes  |
| DB pool (`DB_POOL_MAX`, default 10)  | N pools: total connections = N × `DB_POOL_MAX` (+ worker); must fit the database plan |
| Cache hit/miss counters              | per process (already documented in M5)                                                |
| Sessions, cache, rate limits, queues | already in Redis/Postgres: shared                                                     |

**Search cache.** `GET /api/doctors` answers are kept in Redis for
`SEARCH_CACHE_TTL` seconds (default 5), key = hash of the normalised filters,
**no invalidation**. It was 47% of Postgres time under mixed load. Safe because
search only _shows_ a next free slot; the hold re-checks in Postgres.

```mermaid
flowchart LR
    LB["port 4000"] --> W1["API process 1"]
    LB --> W2["API process 2"]
    P["cluster primary<br/>(supervises)"] -. fork / restart / SIGTERM .-> W1
    P -.-> W2
    W1 & W2 --> PG[("PostgreSQL")]
    W1 & W2 --> R[("Redis: sessions, caches,<br/>rate limits, queues")]
```

## Deployment (M8)

Details, limits and setup: [DEPLOYMENT.md](DEPLOYMENT.md); incidents: [RUNBOOK.md](RUNBOOK.md); why: ADR 0021.

- **Vercel** serves the built React app and rewrites `/api/*` to Render, so
  the browser sees one origin (cookie rules from M1 unchanged).
- **One Render free web service** runs `apps/worker/src/all-in-one.ts`: the
  API (through `cluster.ts`) plus exactly one BullMQ worker in the primary
  process. On SIGTERM the API stops taking requests, then awaits shutdown
  hooks (`apps/api/src/lib/shutdown-hooks.ts`), so the worker finishes its current job.
- **Neon** (direct connection, session state needed) and **Upstash** (TLS,
  eviction off). The worker's idle Redis traffic is tuned for Upstash's monthly quota.
- **CI deploy job** (`.github/workflows/ci.yml`): migrations → Render deploy
  hook → wait until `/api/health/live` reports the commit → Vercel prebuilt
  deploy → `scripts/smoke-test.ts` through the public URL.
- **Demo reset:** nightly (`.github/workflows/demo-reset.yml` → `npm run demo:reset`)
  and the footer's "Reset demo data" button (`POST /api/demo/reset`, on only
  with `DEMO_RESET_BUTTON=on`, once per 10 minutes for the whole site). Both
  call `services/demo-reset.ts` (seed in one transaction + cache invalidation).

## Repository layout

```
apps/api        Express API
apps/worker     BullMQ worker process
apps/web        React + Vite frontend
packages/shared Zod schemas + types shared by all apps
db/migrations   SQL migrations
bench/k6        k6 load-test scripts (M7)
bench/results   Raw benchmark records
scripts/        Deploy helpers run by CI (wait-for-deploy, smoke-test)
render.yaml     Render Blueprint (API + worker service)
docs/           Architecture, API, concurrency, benchmarks, ADRs
```

See [`docs/adr/`](adr/README.md) for why each technology was chosen.
