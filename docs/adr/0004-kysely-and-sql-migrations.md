# ADR 0004: Kysely query builder + plain SQL migrations

**Status:** Accepted (M0), installed in M1 with the first schema.

## Context

The interesting parts of this project are SQL: locks, constraints, isolation
levels. The data layer must show the real SQL, not hide it.

## Decision

- **Kysely** for queries: a type-safe SQL builder. `db.selectFrom('slots').forUpdate()`
  reads almost like the SQL it produces, and the column names are type-checked.
- **Plain `.sql` migration files** in `db/migrations/`, applied in order.
  Constraints like `EXCLUDE USING gist (...)` are written by hand.

## Alternatives considered

- **Prisma**: rejected: generates its own client, hides SQL, and
  row locks / exclusion constraints need raw-SQL escape hatches anyway.
- **Drizzle**: close second; Kysely chosen because it is closer to raw SQL.
- **Raw `pg` only**: rejected: no type checking of column names.

## Interview explanation

"I used Kysely so I could write the exact SQL I want, including FOR UPDATE and
SERIALIZABLE, while still getting type errors when a column name is wrong."
