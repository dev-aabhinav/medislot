import type { JobsOptions } from 'bullmq';

// Queue names and payloads shared by API and worker. Jobs carry ids only;
// handlers re-read Postgres because things may have changed by then.

export const QUEUES = {
  system: 'system',
  holds: 'holds',
  notifications: 'notifications',
  waitlist: 'waitlist',
  maintenance: 'maintenance',
} as const;
export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];

export type ReminderKind = 'reminder_24h' | 'reminder_1h';

// Every job name each queue accepts, with its payload type.
export type JobPayloads = {
  system: { ping: Record<string, never> };
  holds: { 'expire-hold': { holdId: string } };
  notifications: {
    'appointment-reminder': { appointmentId: string; kind: ReminderKind };
    'waitlist-offer': { entryId: string };
  };
  waitlist: {
    promote: { slotId: string };
    'expire-offer': { entryId: string };
  };
  maintenance: {
    'sweep-expired': Record<string, never>;
    'schedule-reminders': Record<string, never>;
    'generate-slots': Record<string, never>;
    'purge-idempotency-keys': Record<string, never>;
  };
};

// How long before the appointment each reminder goes out.
export const REMINDER_LEAD_MS: Record<ReminderKind, number> = {
  reminder_24h: 24 * 60 * 60 * 1000,
  reminder_1h: 60 * 60 * 1000,
};

// Defaults for every job unless a call overrides them.
export const DEFAULT_JOB_OPTIONS: JobsOptions = {
  // Up to 5 tries in total. A failure is often temporary (email provider
  // down for a minute, database restarting), so trying again usually works.
  attempts: 5,
  // Wait 1s, 2s, 4s, 8s between tries (exponential backoff), so a struggling
  // service isn't hammered while it recovers. BullMQ adds the delays.
  backoff: { type: 'exponential', delay: 1000 },
  // Keep finished jobs for a day (enough to inspect), at most 1000 per queue,
  // so Redis memory doesn't grow forever.
  removeOnComplete: { age: 24 * 60 * 60, count: 1000 },
  // Keep failed jobs for 14 days: they are the "dead letter" list an admin
  // reviews and can retry (GET /api/admin/failed-jobs).
  removeOnFail: { age: 14 * 24 * 60 * 60 },
};

// Custom job ids make scheduling idempotent: adding a job whose id already
// exists is a no-op, so the same reminder can't be queued twice. BullMQ
// forbids ':' in custom ids, hence '-'.
export const jobIds = {
  expireHold: (holdId: string) => `expire-hold-${holdId}`,
  reminder: (appointmentId: string, kind: ReminderKind) => `${kind}-${appointmentId}`,
  offerNotice: (entryId: string) => `offer-notice-${entryId}`,
  expireOffer: (entryId: string) => `expire-offer-${entryId}`,
};
