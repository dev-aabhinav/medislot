# MediSlot Architecture

> Status after **M3**: schema with integrity constraints, auth and roles,
> schedules and timezone-correct slot generation, search, and the full booking
> lifecycle (hold, confirm, cancel, atomic reschedule) with four interchangeable
> concurrency strategies and idempotency keys. Background jobs arrive in M4.
> Sections marked _(planned)_ describe the target design.

## Components

```mermaid
flowchart LR
    B["Browser<br/>React + Vite"] -- "/api/* (cookie session)" --> API["API<br/>Express 5, Node 22"]
    API -- "SQL (transactions, locks, constraints)" --> PG[("PostgreSQL 16<br/>system of record")]
    API -- "sessions; later cache, rate limits" --> R[("Redis")]
    API -. "enqueue jobs (M4)" .-> R
    W["Worker<br/>BullMQ"] -- "take jobs" --> R
    W -. "release holds, waitlist, reminders (M4)" .-> PG
    W -. "email / SMS mock (M4)" .-> N["Notification providers"]
```

| Component  | Folder            | Role (clinic analogy)                                                          |
| ---------- | ----------------- | ------------------------------------------------------------------------------ |
| Web app    | `apps/web`        | The waiting-room screen patients and doctors use                               |
| API        | `apps/api`        | The receptionist: checks who you are, reads and writes the register            |
| Worker     | `apps/worker`     | Assistants working through the to-do list on the wall                          |
| Shared     | `packages/shared` | The printed form both receptionist and patient fill in                         |
| PostgreSQL | managed service   | The register, written in pen: the truth                                        |
| Redis      | managed service   | Visitor-badge book (sessions); later whiteboard (cache) and to-do list (queue) |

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
  routes/              health, auth, doctor, admin, catalog, bookings
  scripts/             migrate, seed, generate-slots, bench-booking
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
    E -.->|M4 job| T["tidy up released_at and status"]
```

### Slot states

```mermaid
stateDiagram-v2
    [*] --> available: generated
    available --> held: claimSlot (5-min hold)
    held --> available: released / expired
    held --> held: expired hold taken over by another patient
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

## Background jobs _(planned, M4)_

Hold cleanup, reminders (24 h and 1 h before), waitlist promotion on
cancellation, nightly slot generation, retries with exponential backoff.

## Repository layout

```
apps/api        Express API
apps/worker     BullMQ worker process
apps/web        React + Vite frontend
packages/shared Zod schemas + types shared by all apps
db/migrations   SQL migrations
bench/results   Raw benchmark records
docs/           Architecture, API, concurrency, benchmarks, ADRs
```

See [`docs/adr/`](adr/README.md) for why each technology was chosen.
