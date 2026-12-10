# ADR 0002: Express 5 for the HTTP API

**Status:** Accepted (M0)

## Context

We need an HTTP framework for a REST API with a handful of route groups
(auth, doctors, slots, bookings, admin).

## Decision

Express 5. The app is built in `app.ts` (`createApp(deps)`) and started in
`server.ts`, so tests can run routes in memory with fake dependencies.

## Alternatives considered

- **Express 4**: rejected: async errors are not forwarded to the error
  handler, so every route needs try/catch. Express 5 does it automatically.
- **Fastify**: faster and schema-first, but our bottleneck will be the
  database, not the framework; less familiar to most interviewers.
- **NestJS**: rejected: decorators, modules and DI containers add a lot to
  explain for a small API.

## Consequences

- Huge ecosystem (rate limiters, session stores) is available.
- We bring our own structure (routes → services → db), documented in ARCHITECTURE.md.

## Interview explanation

"Express 5 because it is the most widely understood Node framework and v5
finally sends rejected promises to the central error handler. The framework is
never the bottleneck in a booking system; the database is."
