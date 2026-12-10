# MediSlot

> **Demo only – not for real medical bookings.** All doctors, clinics and
> bookings are fake.

MediSlot is a doctor appointment booking platform built around one hard rule:

**Two patients must never receive the same appointment slot, even when hundreds
of people try to book it at the same moment.**

Status: **M8 – deployment, ready for first deploy.** Free-plan setup (Vercel +
one Render service running API and worker + Neon + Upstash), deploys only from
CI after every check passes (migrate → API → frontend → smoke test), and a
nightly demo reset. See [DEPLOYMENT.md](docs/DEPLOYMENT.md) and [RUNBOOK.md](docs/RUNBOOK.md).
Built on: k6 load testing with two bottlenecks fixed (M7), the React frontend and Concurrency Lab (M6), Redis caching and rate
limits (M5), background jobs (M4), and the booking core with four
double-booking strategies and idempotency keys (M3).

|             |                                                                                                                                                                                                                                                                                                                                                                               |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Live demo   | Not deployed yet (setup steps in [DEPLOYMENT.md](docs/DEPLOYMENT.md))                                                                                                                                                                                                                                                                                                         |
| Performance | One-slot storm, 500 simultaneous requests over HTTP: exactly 1 winner in every run (12/12, 4 strategies). k6 load tests on one 4-vCPU box found and fixed two bottlenecks: browsing at 2,000 req/s, search median 1.16 s → 1.8 ms (now ~3,000 req/s at p95 41 ms); bookings under mixed load, hold p95 3.89 s → 56.5 ms. All load-test traffic, [details](docs/BENCHMARKS.md) |

![MediSlot demo: a patient books a slot, then the Concurrency Lab fires 500 simultaneous requests at one slot](docs/demo.gif)

_Recorded on a local copy with the fake demo data (2026-12-10): patient login,
search, 5-minute hold, confirm, then the Concurrency Lab with 500 requests and
all four strategies. Load-test traffic, not real users._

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
npm run k6 -- /k6/browsing.js   # k6 load tests (Docker), see bench/k6/README.md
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
