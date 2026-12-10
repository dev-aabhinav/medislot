# ADR 0009: Vitest + Supertest, real Postgres/Redis in CI

**Status:** Accepted (M0)

## Context

The most important claim of the project, "zero double bookings", can only be
proven with tests that hit a real database concurrently.

## Decision

- **Vitest** for all unit and integration tests (one `npm test` at the root
  runs every workspace via Vitest projects).
- **Supertest** calls the Express app in memory, no port needed.
- **Unit tests** use fake dependencies (fast, deterministic).
- **Integration tests** use real Postgres and Redis: Docker Compose locally,
  GitHub Actions service containers in CI.
- Later: **Playwright** for end-to-end (M6), **k6** for load (M7).

## Alternatives considered

- **Jest**: slower and needs extra setup for TypeScript and ESM.
- **Mocking the database everywhere**: rejected: mocks cannot prove that a
  lock or constraint actually works.

## Interview explanation

"Concurrency bugs only appear against a real database, so my integration tests
run against real Postgres in CI. Unit tests use fakes for speed."
