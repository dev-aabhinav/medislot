# MediSlot

> **Demo only – not for real medical bookings.** All doctors, clinics and
> bookings are fake.

MediSlot is a doctor appointment booking platform built around one hard rule:

**Two patients must never receive the same appointment slot, even when hundreds
of people try to book it at the same moment.**

|             |                                                                                                                                           |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Live demo   | Not deployed yet: ready to deploy on free plans, steps in [DEPLOYMENT.md](docs/DEPLOYMENT.md)                                             |
| Demo logins | `asha.patel@example.com` (patient), `meera.iyer@example.com` (doctor), `admin.lotus@example.com` (clinic admin); password `demo-password` |
| Status      | Feature complete; 260 automated tests and 12 browser tests run in CI                                                                      |

![MediSlot demo: a patient books a slot, then the Concurrency Lab fires 500 simultaneous requests at one slot](docs/demo.gif)

_Recorded on a local copy with the fake demo data (2026-12-10): patient login,
search, 5-minute hold, confirm, then the Concurrency Lab with 500 requests and
all four strategies. Load-test traffic, not real users._

## Features

- **Patients** search doctors by specialty, clinic and date, see the next free
  slots, hold a slot for 5 minutes (live countdown), confirm, cancel,
  reschedule atomically and join a waitlist with time-limited offers.
- **Doctors** set weekly hours, leave and holidays; slots are generated
  automatically in the clinic's timezone and shown in the viewer's.
- **Clinic admins** manage the clinic and its doctors, see every booking and retry failed background jobs.
- **Concurrency Lab:** fire 2–500 simultaneous booking requests at one slot,
  compare four locking strategies (pessimistic, optimistic, unique constraint,
  serializable) with measured latency, throughput and outcomes, and see the
  database confirm zero double bookings.
- Background jobs (hold expiry, 24 h and 1 h reminders, waitlist promotion,
  daily slot generation) with retries, backoff, a failed-job list and graceful shutdown.
- Redis availability and search caches, rate limits on login, signup and booking.
- Public-demo safety: fake data, a banner on every page, a **Reset demo data**
  button and a nightly reset.

## How double booking is prevented

```mermaid
sequenceDiagram
    participant A as Patient A
    participant B as Patient B
    participant API
    participant PG as PostgreSQL
    A->>API: POST /api/bookings/holds (slot 42)
    B->>API: POST /api/bookings/holds (slot 42)
    API->>PG: claim slot 42 (strategy: optimistic by default)
    API->>PG: claim slot 42
    PG-->>API: A wins (version 7 → 8)
    PG-->>API: B loses (version changed)
    API-->>A: 201 hold, expires in 5 min
    API-->>B: 409 SLOT_UNAVAILABLE
    Note over PG: Even if the strategy had a bug, the partial unique index<br/>(one live hold / one booked appointment per slot) rejects the second claim.
```

Correctness lives in Postgres: constraints and transactions decide. Redis
(caches, sessions, queues) only makes things fast and timely. Details:
[CONCURRENCY.md](docs/CONCURRENCY.md), [SYSTEM_DESIGN.md](docs/SYSTEM_DESIGN.md).

## Architecture

```mermaid
flowchart LR
    B["Browser<br/>React + Vite"] -->|"/api (same origin)"| API["API<br/>Express 5, node:cluster"]
    API --> PG[("PostgreSQL 16<br/>source of truth")]
    API --> R[("Redis<br/>sessions, caches,<br/>rate limits, queues")]
    W["Worker<br/>BullMQ"] --> R
    W --> PG
    W --> M["Email (test inbox / logs)<br/>SMS (mock)"]
```

Production (free plans): Vercel serves the frontend and proxies `/api` to one
Render service running the API and the worker, with Neon Postgres and Upstash
Redis. GitHub Actions deploys only after every check passes. See
[ARCHITECTURE.md](docs/ARCHITECTURE.md) and [DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Measured performance

All numbers are load-test traffic on one 4-vCPU cloud container (load
generator, API, Postgres and Redis on the same machine). Each links to a
record with the command, configuration and raw output.

| What                                                           | Result                                                                                                                                                                 |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One-slot storm, 500 simultaneous holds over HTTP, 4 strategies | Exactly 1 winner and 0 double bookings in 12/12 runs ([k6](bench/results/2026-12-10-k6-load-tests.md))                                                                 |
| Same at database level, up to 500 concurrent                   | 40/40 storms: 1 winner, 0 double bookings; median wall at N = 500: optimistic 76.1 ms, pessimistic 423.6 ms ([record](bench/results/2026-12-10-booking-strategies.md)) |
| Availability reads, Redis cache off → on                       | 1,414 → 4,262 req/s, hit rate 99.9% read-only, 94.9% with writes ([record](bench/results/2026-12-10-availability-cache.md))                                            |
| Browsing at 2,000 req/s, before → after fixes                  | Doctor search median 1.16 s → 1.8 ms; ~3,000 req/s at p95 41 ms after ([k6](bench/results/2026-12-10-k6-load-tests.md))                                                |
| Mixed load (1,200 views/s + 30 bookings/s)                     | Hold p95 3.89 s → 56.5 ms; 0 double bookings ([k6](bench/results/2026-12-10-k6-load-tests.md))                                                                         |
| Idle worker Redis traffic                                      | ~9.1 → ~1.2 commands/s with production settings ([record](bench/results/2026-12-10-redis-idle-worker-commands.md))                                                     |

Not measured yet: the deployed site. More in [BENCHMARKS.md](docs/BENCHMARKS.md).

## Tech stack

TypeScript (run directly by Node 22) · Express 5 · PostgreSQL 16 · Kysely ·
Redis · BullMQ · React 19 · Vite · Tailwind CSS · Zod · Vitest · Playwright ·
k6 · Docker · GitHub Actions. Every choice is explained in [`docs/adr/`](docs/adr/README.md).

## Quick start

Requirements: Node 22.18+ and Docker.

```bash
git clone https://github.com/dev-aabhinav/medislot.git
cd medislot
cp .env.example .env
npm install
docker compose up -d --wait    # Postgres, Redis, Mailpit (test inbox: http://localhost:8025)
npm run db:migrate             # create the tables
npm run db:seed                # fake clinics, doctors, patients (password: demo-password)

npm run dev:api                # http://localhost:4000/api/health/ready
npm run dev:worker             # runs background jobs; emails land in Mailpit
npm run dev:web                # http://localhost:5173
```

The production image: `docker build -t medislot .` then run it with
`DATABASE_URL` and `REDIS_URL` set (`node apps/worker/src/all-in-one.ts` runs
the API and worker together).

## Checks

```bash
npm run lint          # ESLint
npm run format:check  # Prettier
npm run typecheck     # tsc, every workspace
npm test              # Vitest, every workspace (needs docker compose up)
npm run e2e           # Playwright browser tests (needs docker compose up;
                      # first time: cd apps/web && npx playwright install chromium)
npm run build         # production build of the web app
npm run k6 -- /k6/browsing.js   # k6 load tests (Docker), see bench/k6/README.md
```

## Documentation

| Doc                                                                 | What                                                              |
| ------------------------------------------------------------------- | ----------------------------------------------------------------- |
| [ARCHITECTURE.md](docs/ARCHITECTURE.md)                             | Components, schema, booking lifecycle, jobs, cache keys, diagrams |
| [SYSTEM_DESIGN.md](docs/SYSTEM_DESIGN.md)                           | Requirements, consistency, failure modes, scaling, comparisons    |
| [CONCURRENCY.md](docs/CONCURRENCY.md)                               | The four strategies, benchmarks, final choice                     |
| [API.md](docs/API.md)                                               | Every endpoint with examples and errors                           |
| [BENCHMARKS.md](docs/BENCHMARKS.md)                                 | Every measured number and its record                              |
| [DEPLOYMENT.md](docs/DEPLOYMENT.md) / [RUNBOOK.md](docs/RUNBOOK.md) | Hosting, CI/CD, incidents                                         |
| [docs/adr/](docs/adr/README.md)                                     | 21 architecture decision records                                  |

## Repository structure

```
apps/
  api/          Express API (routes, booking strategies, jobs, caches)
  worker/       BullMQ worker; all-in-one.ts runs it inside the API container
  web/          React frontend and Playwright tests
packages/
  shared/       Zod schemas and types shared by all apps
db/migrations/  SQL migrations
bench/          k6 scripts and benchmark records
scripts/        Deploy helpers used by CI
docs/           Architecture, system design, API, ADRs, runbook
render.yaml     Render Blueprint
```

## License

[MIT](LICENSE)
