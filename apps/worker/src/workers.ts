import { Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { QUEUES } from '@medislot/api/jobs';
import type { Processor, QueueName } from '@medislot/api/jobs';

// One BullMQ Worker per queue. A Worker is the assistant who takes the top
// card off one to-do list, does it, and reports back to Redis.
//
// What BullMQ does for us (and why each matters):
//   - A job being worked on is LOCKED in Redis for `lockDuration`; the worker
//     keeps renewing the lock while it runs.
//   - If the worker process dies (crash, kill -9, machine lost), the lock
//     stops being renewed. Every `stalledInterval`, workers look for such
//     "stalled" jobs and put them back in the queue, so another worker
//     picks them up. That is how a crash loses no work.
//   - A job that stalls more than `maxStalledCount` times is moved to the
//     failed list instead, so one poison job can't crash workers forever.
//   - A thrown error = failed attempt → retried with exponential backoff
//     (attempts/backoff in DEFAULT_JOB_OPTIONS) → after the last attempt it
//     stays in the failed list for an admin to inspect and retry.

export type WorkerTuning = {
  // Seconds an idle worker blocks on Redis waiting for a job. New jobs wake
  // it at once, and it never sleeps past a delayed job's due time, so a longer
  // wait only means fewer "anything yet?" commands.
  drainDelay?: number;
  lockDuration?: number;
  stalledInterval?: number;
  maxStalledCount?: number;
};

// How many jobs of each queue ONE worker process runs at the same time.
// Notifications mostly wait on the network, so more can run at once.
// Maintenance jobs are whole-table sweeps: one at a time is plenty.
const CONCURRENCY: Record<QueueName, number> = {
  system: 2,
  holds: 5,
  notifications: 10,
  waitlist: 5,
  maintenance: 1,
};

export function createWorkers(opts: {
  connection: Redis;
  processors: Record<QueueName, Processor>;
  prefix?: string;
  tuning?: WorkerTuning;
  log?: (line: string) => void;
}): Worker[] {
  const log = opts.log ?? console.log;
  return Object.values(QUEUES).map((name) => {
    const worker = new Worker(name, opts.processors[name], {
      connection: opts.connection,
      prefix: opts.prefix,
      concurrency: CONCURRENCY[name],
      drainDelay: opts.tuning?.drainDelay ?? 5,
      lockDuration: opts.tuning?.lockDuration ?? 30_000,
      stalledInterval: opts.tuning?.stalledInterval ?? 30_000,
      maxStalledCount: opts.tuning?.maxStalledCount ?? 1,
    });
    worker.on('failed', (job, err) => {
      const attempts = job?.opts.attempts ?? 1;
      const final = (job?.attemptsMade ?? 0) >= attempts;
      log(
        `[${name}] ${job?.name}#${job?.id} failed (attempt ${job?.attemptsMade}/${attempts})` +
          `${final ? ' → moved to failed list' : ', will retry'}: ${err.message}`,
      );
    });
    // Without an 'error' listener, a Redis hiccup inside the worker would be
    // an unhandled error event and crash the process.
    worker.on('error', (err) => log(`[${name}] worker error: ${err.message}`));
    return worker;
  });
}
