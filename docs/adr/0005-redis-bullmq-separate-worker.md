# ADR 0005: Redis + BullMQ, worker as a separate process

**Status:** Accepted (M0)

## Context

Several things must happen _later_, not during a request: release a hold after
5 minutes, remind 24 h and 1 h before, offer a freed slot to the waitlist,
generate tomorrow's slots. Some will fail (email provider down) and must retry.

## Decision

- **BullMQ** on **Redis** for jobs: delayed jobs, retries with exponential
  backoff, a failed-job list, graceful shutdown.
- The same Redis also serves the availability cache and rate limits.
- Jobs run in a **separate worker process** (`apps/worker`), not inside the API.

## Alternatives considered

- **Postgres-based queue** (pg-boss, `SKIP LOCKED`): one less service and a
  strong option; rejected because the brief asks for BullMQ and we need Redis
  for caching anyway.
- **RabbitMQ / SQS**: rejected: another service, no built-in delayed jobs (RabbitMQ).
- **`setTimeout` in the API**: rejected: lost on every restart.

## Consequences

- Jobs are hints, not the source of truth: a hold that the job forgot to
  release is still free because Postgres checks `expires_at`.
- Workers need `maxRetriesPerRequest: null` on their Redis connection.
- Clinic analogy: the to-do list on the reception wall; workers are assistants.

## Interview explanation

"Background work goes through BullMQ in a separate worker process, so a slow
email can never slow a booking. Jobs are only an optimisation: correctness
lives in Postgres, so a late or lost job can't cause a double booking."
