# MediSlot

> **Demo only – not for real medical bookings.** All doctors, clinics and
> bookings are fake.

MediSlot is a doctor appointment booking platform built around one hard rule:

**Two patients must never receive the same appointment slot, even when hundreds
of people try to book it at the same moment.**

Status: **M2 – schedules, slots and search.** Database-enforced
double-booking guards, login and roles, doctor weekly schedules and leave,
timezone-correct slot generation, doctor search and availability. Booking
(hold → confirm) arrives in M3.

|             |                  |
| ----------- | ---------------- |
| Live demo   | Not deployed yet |
| Performance | Not measured yet |

## Planned features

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
docker compose up -d --wait    # Postgres + Redis
npm run db:migrate             # create the tables
npm run db:seed                # fake clinics, doctors, patients (password: demo-password)

npm run dev:api                # http://localhost:4000/api/health/ready
npm run dev:worker
npm run dev:web                # http://localhost:5173
```

## Checks

```bash
npm run lint          # ESLint
npm run format:check  # Prettier
npm run typecheck     # tsc, every workspace
npm test              # Vitest, every workspace (needs docker compose up)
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
