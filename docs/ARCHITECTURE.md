# MediSlot Architecture

> Status after **M0**: the skeleton runs end to end (API with health checks,
> worker with a test job, web placeholder, Postgres + Redis). Booking logic
> starts in M1–M3. Sections marked _(planned)_ describe the target design.

## Components

```mermaid
flowchart LR
    B["Browser<br/>React + Vite"] -- "/api/* (cookie session)" --> API["API<br/>Express 5, Node 22"]
    API -- "SQL (transactions, locks, constraints)" --> PG[("PostgreSQL 16<br/>system of record")]
    API -- "cache, sessions, rate limits" --> R[("Redis")]
    API -- "enqueue jobs" --> R
    W["Worker<br/>BullMQ"] -- "take jobs" --> R
    W -- "release holds, waitlist, reminders" --> PG
    W -. "email / SMS (mock)" .-> N["Notification providers"]
```

| Component  | Folder            | Role (clinic analogy)                                               |
| ---------- | ----------------- | ------------------------------------------------------------------- |
| Web app    | `apps/web`        | The waiting-room screen patients and doctors use                    |
| API        | `apps/api`        | The receptionist: checks who you are, reads and writes the register |
| Worker     | `apps/worker`     | Assistants working through the to-do list on the wall               |
| Shared     | `packages/shared` | The printed form both receptionist and patient fill in              |
| PostgreSQL | managed service   | The register, written in pen: the truth                             |
| Redis      | managed service   | The whiteboard (cache) and the to-do list (job queue)               |

## Request flow (M0)

1. Browser calls `GET /api/health/ready`. In development Vite forwards
   `/api` to the API on port 4000, so the browser sees one origin.
2. `app.ts` routes it to `routes/health.ts`.
3. The route runs `SELECT 1` on Postgres and `PING` on Redis **in parallel**,
   each with a 1-second timeout.
4. Both up → `200 {status:"ok"}`; either down → `503 {status:"degraded"}`
   naming which one.

`GET /api/health/live` answers `200` without touching any dependency: it only
proves the process is alive.

## Key rules (hold from M0 onward)

- **Correctness lives in Postgres.** Redis and jobs make things fast and
  timely, but a lost cache entry or a late job can never cause a double booking.
- **All timestamps are UTC** (`timestamptz`, connections forced to
  `timezone=UTC`); conversion to the user's zone (default `Asia/Kolkata`)
  happens only for display.
- **Config is validated at startup** (`config/env.ts`): a bad value stops the
  process immediately with a readable message.
- **Graceful shutdown** in both API and worker: stop taking new work, finish
  what is in flight, close connections.

## Double-booking prevention _(planned, M3)_

Four strategies behind one interface, compared with real measurements in
`docs/CONCURRENCY.md`: pessimistic (`SELECT … FOR UPDATE`), optimistic
(version column), unique/exclusion constraints, and `SERIALIZABLE` with
retries. Whatever the strategy, a database constraint is the final safety net.

## Repository layout

```
apps/api        Express API (app.ts builds, server.ts listens)
apps/worker     BullMQ worker process
apps/web        React + Vite frontend
packages/shared Zod schemas + types shared by all apps
db/migrations   SQL migrations (from M1)
bench/results   Raw benchmark records (from M3)
docs/           Architecture, ADRs, later API/CONCURRENCY/SYSTEM_DESIGN
```

See [`docs/adr/`](adr/README.md) for why each technology was chosen.
