# ADR 0016: Background jobs: queued after commit, idempotent handlers, a sweep as safety net

**Status:** Accepted (M4)

## Context

M4 adds work that happens later or elsewhere: hold expiry, reminders, waitlist
promotion and offer expiry, daily slot generation, cleanup. BullMQ on Redis
was chosen in ADR 0005. Three questions remained: where the job code lives,
when jobs are queued relative to the database transaction, and what happens
when Redis or a worker fails.

## Decision

1. **Handlers live in the API package** (`apps/api/src/jobs`, exported as
   `@medislot/api/jobs`), next to the booking and waitlist code they call.
   `apps/worker` is only the process: it creates BullMQ workers, schedules
   recurring jobs and shuts down gracefully.
2. **Jobs are queued after COMMIT**, by a producer that never throws: if Redis
   is down the booking still succeeds and the error is logged.
3. **Correctness never depends on a job.** Expiry is a column (`expires_at`)
   checked by every query. A job only tidies state and moves things along.
4. **Every handler is idempotent** (BullMQ is at-least-once): jobs carry ids
   only, handlers lock and re-read, and do nothing if the work is done. Fixed
   job ids prevent duplicate scheduling; `notification_log` prevents duplicate sends.
5. **Safety nets repair lost jobs:** a sweep every minute releases expired
   holds and offers; an hourly job re-queues upcoming reminders.
6. Retries: 5 attempts, exponential backoff from 1 s; `UnrecoverableError` for
   permanent errors; failed jobs kept 14 days with an admin list and retry.

## Alternatives considered

- **Transactional outbox** (write "job to send" rows in the same transaction,
  a relay moves them to Redis). Closes the gap between commit and enqueue
  completely. Rejected for now: more moving parts, and here every lost job is
  already repaired by a sweep within a minute or an hour. Worth it if a job
  ever becomes the only record of something (e.g. a payment capture).
- **Enqueue inside the transaction.** If the transaction then rolls back, the
  job runs for something that never happened. Rejected.
- **Handlers in the worker app, sharing code through a new package.** Cleaner
  dependency arrows, but a large move of db/ and booking/ for no behaviour change.
- **Postgres-only queue (pg-boss, SKIP LOCKED polling).** One less system, and
  transactional enqueue for free. Rejected because the brief asks for BullMQ,
  and delayed jobs, cron schedules and a failed list come built in.
- **setTimeout in the API for hold expiry.** Lost on every restart and only one
  process knows about it. Rejected.

## Consequences

- A Redis outage delays tidy-up and reminders but never causes a wrong booking.
- A crash after sending a notification but before recording it can send that
  one message twice (at-least-once). Accepted and documented.
- The worker image needs the API's source (already in the single Dockerfile).

## Interview explanation

"Jobs are queued only after the database commits, so a job never refers to
something that rolled back. BullMQ is at-least-once, so every handler re-reads
the row and is safe to run twice, and correctness never depends on a job
running: holds expire by a timestamp. A one-minute sweep repairs anything a
lost job missed. A transactional outbox would close the last gap; I chose not
to need it."
