# ADR 0011: Vercel + Render + Neon + Upstash, all free tiers

**Status:** Accepted (M0). Deployment work happens in M8; costs re-checked then.

## Context

The demo must be public, with managed Postgres and Redis, at no cost unless
the owner approves a paid plan.

## Decision

| Part                              | Host               | Plan         |
| --------------------------------- | ------------------ | ------------ |
| Frontend (static build)           | Vercel             | Hobby (free) |
| API (Docker image from this repo) | Render web service | Free         |
| PostgreSQL                        | Neon               | Free         |
| Redis                             | Upstash            | Free         |
| CI/CD                             | GitHub Actions     | Free         |

The backend ships as **one Docker image** with two start commands (API and
worker), see `Dockerfile`.

## Open questions

- Where the worker runs (inside the free API service vs. a paid ~$7/month
  Render worker): decided in M4, owner approves any cost.
- Free-tier limits (Render free services sleep when idle; Upstash has a
  monthly command limit that BullMQ polling consumes): measured, not guessed, in M8.

## Interview explanation

"Everything runs on free tiers: static frontend on Vercel, one Docker image on
Render, managed Postgres on Neon and Redis on Upstash. I documented the
free-tier limits and what I'd pay for first if the demo got real traffic."
