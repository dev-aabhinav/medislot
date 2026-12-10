import { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { withTimeout } from '../lib/with-timeout.ts';
import { DEFAULT_JOB_OPTIONS, QUEUES, REMINDER_LEAD_MS, jobIds } from './queues.ts';
import type { QueueName, ReminderKind } from './queues.ts';

// The producer is how the API (and jobs themselves) put cards on the to-do
// lists. Callers describe WHAT happened ("a hold was created", "a slot was
// freed"); the producer decides which jobs that means and when they run.
//
// IMPORTANT: these are called AFTER the database transaction has committed.
// If Redis is down, the booking has still happened and must not be undone,
// so every method logs the error instead of throwing. Nothing about
// correctness depends on these jobs: holds and offers expire by their
// `expires_at` column, and the every-minute sweep (maintenance queue) tidies
// up anything a lost job missed. See docs/adr/0016.
export interface JobProducer {
  holdCreated(hold: { holdId: string; expiresAt: Date | string }): Promise<void>;
  appointmentBooked(appt: { appointmentId: string; startsAt: Date | string }): Promise<void>;
  slotFreed(slotId: string): Promise<void>;
  offerCreated(offer: { entryId: string; expiresAt: Date | string }): Promise<void>;
}

export type Queues = Record<QueueName, Queue>;

export type ProducerOptions = {
  // Namespaces every Redis key; tests use a unique prefix so parallel test
  // runs can't see each other's jobs. Default 'bull'.
  prefix?: string;
  // Give up on Redis after this long so a request never hangs on it.
  timeoutMs?: number;
  log?: (message: string) => void;
};

export function createQueues(connection: Redis, prefix?: string): Queues {
  const make = (name: QueueName) =>
    new Queue(name, { connection, prefix, defaultJobOptions: DEFAULT_JOB_OPTIONS });
  return {
    system: make(QUEUES.system),
    holds: make(QUEUES.holds),
    notifications: make(QUEUES.notifications),
    waitlist: make(QUEUES.waitlist),
    maintenance: make(QUEUES.maintenance),
  };
}

// Milliseconds from now until `at` (never negative: "now" if it's past).
const delayUntil = (at: Date | string, now = Date.now()) =>
  Math.max(0, new Date(at).getTime() - now);

export function createJobProducer(
  queues: Queues,
  opts: ProducerOptions = {},
): JobProducer & { close(): Promise<void> } {
  const timeoutMs = opts.timeoutMs ?? 2000;
  const log = opts.log ?? ((m: string) => console.error(m));

  // Run one enqueue; on failure log and carry on (see the comment at the top).
  async function safely(what: string, fn: () => Promise<unknown>): Promise<void> {
    try {
      await withTimeout(fn(), timeoutMs);
    } catch (err) {
      log(`[jobs] could not queue ${what}: ${(err as Error).message}`);
    }
  }

  return {
    holdCreated: ({ holdId, expiresAt }) =>
      safely('expire-hold', () =>
        queues.holds.add(
          'expire-hold',
          { holdId },
          // Run when the hold expires (+1s so the database clock agrees it has).
          { jobId: jobIds.expireHold(holdId), delay: delayUntil(expiresAt) + 1000 },
        ),
      ),

    appointmentBooked: ({ appointmentId, startsAt }) =>
      safely('reminders', () => scheduleReminders(queues, appointmentId, startsAt)),

    slotFreed: (slotId) =>
      safely('waitlist promote', () => queues.waitlist.add('promote', { slotId })),

    offerCreated: ({ entryId, expiresAt }) =>
      safely('offer jobs', () =>
        Promise.all([
          queues.notifications.add(
            'waitlist-offer',
            { entryId },
            { jobId: jobIds.offerNotice(entryId) },
          ),
          queues.waitlist.add(
            'expire-offer',
            { entryId },
            { jobId: jobIds.expireOffer(entryId), delay: delayUntil(expiresAt) + 1000 },
          ),
        ]),
      ),

    close: async () => {
      await Promise.all(Object.values(queues).map((q) => q.close()));
    },
  };
}

// Queue the 24h and 1h reminders. A reminder whose send time has already
// passed (booking made 30 minutes before the visit) is skipped: a "your
// appointment is in 24 hours" message would be wrong. Exported for the
// hourly reconcile job, which re-queues anything that was lost.
export async function scheduleReminders(
  queues: Queues,
  appointmentId: string,
  startsAt: Date | string,
  now = Date.now(),
): Promise<ReminderKind[]> {
  const scheduled: ReminderKind[] = [];
  for (const kind of ['reminder_24h', 'reminder_1h'] as const) {
    const sendAt = new Date(startsAt).getTime() - REMINDER_LEAD_MS[kind];
    if (sendAt <= now) continue;
    await queues.notifications.add(
      'appointment-reminder',
      { appointmentId, kind },
      { jobId: jobIds.reminder(appointmentId, kind), delay: sendAt - now },
    );
    scheduled.push(kind);
  }
  return scheduled;
}

// For API tests that don't run a worker: records what WOULD be queued.
export function createRecordingProducer(): JobProducer & {
  calls: { type: keyof JobProducer; payload: unknown }[];
} {
  const calls: { type: keyof JobProducer; payload: unknown }[] = [];
  return {
    calls,
    holdCreated: async (p) => void calls.push({ type: 'holdCreated', payload: p }),
    appointmentBooked: async (p) => void calls.push({ type: 'appointmentBooked', payload: p }),
    slotFreed: async (p) => void calls.push({ type: 'slotFreed', payload: p }),
    offerCreated: async (p) => void calls.push({ type: 'offerCreated', payload: p }),
  };
}
