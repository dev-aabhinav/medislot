import { UnrecoverableError } from 'bullmq';
import type { Job } from 'bullmq';
import * as handlers from './handlers.ts';
import type { JobDeps } from './handlers.ts';
import type { JobPayloads, QueueName } from './queues.ts';

// Connects BullMQ jobs to the handlers: one processor function per queue,
// which looks at job.name and calls the matching handler. Whatever the
// processor returns is saved as the job's result; whatever it throws marks
// the attempt as failed, and BullMQ retries with backoff.

export type Processor = (job: Job) => Promise<unknown>;

// An unknown job name will never succeed, so retrying is pointless:
// UnrecoverableError sends it straight to the failed list.
function unknown(queue: string, job: Job): never {
  throw new UnrecoverableError(`Unknown ${queue} job: ${job.name}`);
}

export function createProcessors(deps: JobDeps): Record<QueueName, Processor> {
  return {
    system: async (job) => (job.name === 'ping' ? 'pong' : unknown('system', job)),

    holds: async (job) => {
      if (job.name === 'expire-hold') {
        const { holdId } = job.data as JobPayloads['holds']['expire-hold'];
        return handlers.expireHold(deps, holdId);
      }
      return unknown('holds', job);
    },

    notifications: async (job) => {
      switch (job.name) {
        case 'appointment-reminder':
          return handlers.sendReminder(
            deps,
            job.data as JobPayloads['notifications']['appointment-reminder'],
          );
        case 'waitlist-offer':
          return handlers.notifyOffer(
            deps,
            (job.data as JobPayloads['notifications']['waitlist-offer']).entryId,
          );
        default:
          return unknown('notifications', job);
      }
    },

    waitlist: async (job) => {
      switch (job.name) {
        case 'promote':
          return handlers.promote(deps, (job.data as JobPayloads['waitlist']['promote']).slotId);
        case 'expire-offer':
          return handlers.expireOfferJob(
            deps,
            (job.data as JobPayloads['waitlist']['expire-offer']).entryId,
          );
        default:
          return unknown('waitlist', job);
      }
    },

    maintenance: async (job) => {
      switch (job.name) {
        case 'sweep-expired':
          return handlers.sweepExpired(deps);
        case 'schedule-reminders':
          return handlers.scheduleUpcomingReminders(deps);
        case 'generate-slots':
          return handlers.generateDailySlots(deps);
        case 'purge-idempotency-keys':
          return handlers.purgeIdempotencyKeys(deps);
        default:
          return unknown('maintenance', job);
      }
    },
  };
}
