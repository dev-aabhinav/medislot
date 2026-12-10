import type { Queues } from '@medislot/api/jobs';

// Recurring jobs. upsertJobScheduler is idempotent: every worker process
// calls it at startup, and Redis keeps exactly one schedule per id, so
// running two workers doesn't run each job twice.
//
// Cron patterns: minute hour day-of-month month day-of-week.
export async function registerSchedules(
  queues: Queues,
  timezone: string,
  opts: { sweepEverySeconds?: number } = {},
): Promise<void> {
  // Safety net for lost hold/offer expiry jobs (see handlers.sweepExpired).
  await queues.maintenance.upsertJobScheduler(
    'sweep-expired',
    { every: (opts.sweepEverySeconds ?? 60) * 1000 },
    { name: 'sweep-expired', data: {} },
  );
  // Hourly at :05, re-queue reminders that may have been lost.
  await queues.maintenance.upsertJobScheduler(
    'schedule-reminders',
    { pattern: '5 * * * *' },
    { name: 'schedule-reminders', data: {} },
  );
  // 00:30 clinic time every day: top up slots SLOT_HORIZON_DAYS ahead.
  // `tz` makes "00:30" mean 00:30 in India, not in UTC.
  await queues.maintenance.upsertJobScheduler(
    'generate-slots',
    { pattern: '30 0 * * *', tz: timezone },
    { name: 'generate-slots', data: {} },
  );
  // 03:00 daily: delete idempotency keys older than 24 hours.
  await queues.maintenance.upsertJobScheduler(
    'purge-idempotency-keys',
    { pattern: '0 3 * * *', tz: timezone },
    { name: 'purge-idempotency-keys', data: {} },
  );
}
