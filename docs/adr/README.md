# Architecture Decision Records

One file per important decision: what we chose, what we rejected, and why.
A decision is never edited after it is accepted; if it changes, a new ADR
supersedes it, so the history of _why_ stays readable.

| #                                             | Decision                                            | Status   |
| --------------------------------------------- | --------------------------------------------------- | -------- |
| [0001](0001-typescript-on-node-22.md)         | TypeScript on Node 22, run directly (no build step) | Accepted |
| [0002](0002-express-5.md)                     | Express 5 for the HTTP API                          | Accepted |
| [0003](0003-postgresql.md)                    | PostgreSQL as the system of record                  | Accepted |
| [0004](0004-kysely-and-sql-migrations.md)     | Kysely query builder + plain SQL migrations         | Accepted |
| [0005](0005-redis-bullmq-separate-worker.md)  | Redis + BullMQ, worker as a separate process        | Accepted |
| [0006](0006-session-auth.md)                  | Server-side sessions in an httpOnly cookie          | Accepted |
| [0007](0007-zod-shared-schemas.md)            | Zod schemas shared by API and web                   | Accepted |
| [0008](0008-react-vite-tailwind.md)           | React + Vite + Tailwind for the frontend            | Accepted |
| [0009](0009-testing-strategy.md)              | Vitest + Supertest, real Postgres/Redis in CI       | Accepted |
| [0010](0010-npm-workspaces-monorepo.md)       | One repo, npm workspaces                            | Accepted |
| [0011](0011-hosting.md)                       | Vercel + Render + Neon + Upstash, all free tiers    | Accepted |
| [0012](0012-scrypt-password-hashing.md)       | scrypt for password hashing                         | Accepted |
| [0013](0013-schema-conventions.md)            | Schema conventions and SQL migrations               | Accepted |
| [0014](0014-slot-generation-in-sql.md)        | Generate slots in SQL, Postgres does timezone math  | Accepted |
| [0015](0015-default-booking-strategy.md)      | Optimistic locking is the default booking strategy  | Accepted |
| [0016](0016-background-job-design.md)         | Jobs after commit, idempotent handlers, sweep net   | Accepted |
| [0017](0017-notifications.md)                 | Email via a test inbox, SMS behind a mock           | Accepted |
| [0018](0018-cache-and-rate-limits.md)         | Versioned cache-aside; sliding-window rate limits   | Accepted |
| [0019](0019-frontend-and-concurrency-lab.md)  | Plain React SPA; Lab streams from an API endpoint   | Accepted |
| [0020](0020-cluster-mode-and-search-cache.md) | Cluster mode; 5-second doctor search cache          | Accepted |
| [0021](0021-free-tier-deployment.md)          | Free-plan deployment, worker in the API container   | Accepted |

Template: Context → Decision → Alternatives considered → Consequences → Interview explanation.
