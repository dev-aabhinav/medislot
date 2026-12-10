import { Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { QUEUES } from '@medislot/api/jobs';
import type { Processor, QueueName } from '@medislot/api/jobs';

// One BullMQ Worker per queue. Active jobs are locked for lockDuration and
// the lock is renewed while running; if a worker dies, the job shows up as
// stalled at the next stalledInterval check and is retried elsewhere
// (maxStalledCount = 1, then it goes to the failed list). Thrown errors retry
// with backoff (DEFAULT_JOB_OPTIONS) before landing in the failed list.

export type WorkerTuning = {
  // Seconds an idle worker blocks on Redis waiting for a job. New jobs wake
  // it at once, and it never sleeps past a delayed job's due time, so a longer
  // wait only means fewer "anything yet?" commands.
  drainDelay?: number;
  lockDuration?: number;
  stalledInterval?: number;
  maxStalledCount?: number;
};

// How many jobs of each queue one worker process runs at the same time.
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
