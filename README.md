# MediSlot

> **Demo only – not for real medical bookings.** All doctors, clinics and
> bookings are fake.

MediSlot is a doctor appointment booking platform built around one hard rule:

**Two patients must never receive the same appointment slot, even when hundreds
of people try to book it at the same moment.**

Status: **M6 – frontend.** Patient, doctor and clinic admin dashboards in
React, and the **Concurrency Lab**: pick a slot, fire 100–500 simultaneous
booking attempts, watch them land live and compare four locking strategies,
with the database checked afterwards for double bookings. Browser tests
(Playwright) on desktop and phone sizes.
Built on: Redis caching and rate limits (M5), background jobs with retries,
reminders and a waitlist (M4), and the booking core with four double-booking
strategies and idempotency keys (M3).

|             |                                                                                                                                                                                                                                                                                                                                       |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Live demo   | Not deployed yet                                                                                                                                                                                                                                                                                                                      |
| Performance | One-slot storm, 500 simultaneous requests: exactly 1 winner in every run; median 76 ms with optimistic locking vs 424 ms with `FOR UPDATE` (DB level). Availability reads with the Redis cache: 1,414 → 4,262 req/s, 99.9% hit rate read-only, 94.9% with writes (same machine). All load-test traffic, [details](docs/BENCHMARKS.md) |

## Features

- Patients, doctors and clinic admins with role-based access
- Weekly doctor schedules, leave, automatic slot generation, timezone-aware display
- Hold a slot for 5 minutes → confirm → booked; idempotent requests
- Cancellation, atomic rescheduling, waitlist with expiring offers
- Background jobs (hold expiry, reminders, waitlist promotion) with retries
- Redis caching and rate limiting
- A **Concurrency Lab** page that fires hundreds of simultaneous bookings at
  one slot and compares four locking strategies with real measurements

## Tech stack

TypeScript · Node 22 · Express 5 · PostgreSQL 16 · Redis · BullMQ · React 19 ·
Vite · Tailwind CSS · Zod · Vitest · GitHub Actions. Every choice is explained
in [`docs/adr/`](docs/adr/README.md).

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

## Checks

```bash
npm run lint          # ESLint
npm run format:check  # Prettier
npm run typecheck     # tsc, every workspace
npm test              # Vitest, every workspace (needs docker compose up)
npm run e2e           # Playwright browser tests (needs docker compose up;
                      # first time: cd apps/web && npx playwright install chromium)
npm run build         # production build of the web app
```

## Repository structure

```
apps/
  api/        Express API
  worker/     Background job worker (BullMQ)
  web/        React frontend
packages/
  shared/     Schemas and types shared by all apps
db/migrations/  SQL migrations
docs/         Architecture, API reference and decision records
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the architecture and schema, and
[docs/API.md](docs/API.md) for every endpoint.

## License

[MIT](LICENSE)
