# ADR 0003: PostgreSQL as the system of record

**Status:** Accepted (M0)

## Context

The core promise is: **two patients must never get the same slot**, even with
hundreds of simultaneous requests. That guarantee must hold even if the API has
a bug or Redis is down, so it has to live in the database.

## Decision

PostgreSQL 16. All times are stored as `timestamptz` in UTC; every connection
is forced to `timezone=UTC` in the pool settings.

Postgres gives us all four concurrency strategies the project compares (M3):
row locks (`SELECT … FOR UPDATE`), optimistic version columns, unique and
**exclusion constraints** (no two overlapping time ranges for a doctor), and
`SERIALIZABLE` transactions.

## Alternatives considered

- **MongoDB**: rejected: no exclusion constraints, and multi-document
  transactions are a later addition with more caveats.
- **MySQL**: good, but no exclusion constraints and weaker range types.

## Consequences

- Correctness never depends on Redis: a hold is a row with `expires_at`, so
  even if the expiry job is late, an expired hold is treated as free.
- Clinic analogy: Postgres is the register written in pen.

## Interview explanation

"The no-double-booking rule is enforced by Postgres itself, with constraints
and transactions, not by application code. Application checks can race;
a unique or exclusion constraint cannot."
