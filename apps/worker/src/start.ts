import { Redis } from 'ioredis';
import {
  createAvailabilityCache,
  createConsoleEmailSender,
  createDatabase,
  createDbPool,
  createJobProducer,
  createMailpitSender,
  createMockSmsSender,
  createNotifier,
  createProcessors,
  createQueues,
} from '@medislot/api/jobs';
import type { WorkerEnv } from './env.ts';
import { registerSchedules } from './schedules.ts';
import { createWorkers } from './workers.ts';

// Starts every BullMQ worker and the recurring schedules, and returns how to
// stop them. Two entry points use it:
//   main.ts        - the worker as its own process (docker-compose, paid hosting)
//   all-in-one.ts  - the worker inside the API's container (free hosting, M8)

export type RunningWorker = { stop(): Promise<void> };

export async function startWorker(
  env: WorkerEnv,
  log: (line: string) => void = console.log,
): Promise<RunningWorker> {
  // BullMQ workers wait on Redis with blocking commands that can take a long
  // time. maxRetriesPerRequest: null tells ioredis never to give up on them;
  // BullMQ requires this setting for workers.
  const connection = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
  const db = createDatabase(createDbPool(env.DATABASE_URL, env.WORKER_DB_POOL_MAX));
  // Jobs queue follow-up jobs too (an expired offer → promote the next patient).
  const queues = createQueues(connection);
  const producer = createJobProducer(queues);
  const email = env.MAILPIT_URL
    ? createMailpitSender(env.MAILPIT_URL, env.EMAIL_FROM)
    : createConsoleEmailSender();
  const notifier = createNotifier({ db, email, sms: createMockSmsSender() });

  const workers = createWorkers({
    connection,
    tuning: {
      drainDelay: env.WORKER_DRAIN_DELAY,
      stalledInterval: env.WORKER_STALLED_INTERVAL * 1000,
    },
    processors: createProcessors({
      db,
      producer,
      notifier,
      slotHorizonDays: env.SLOT_HORIZON_DAYS,
      // Same Redis keys as the API's cache, so a job's invalidation wipes what the API serves.
      cache: createAvailabilityCache(connection),
    }),
    log,
  });
  await registerSchedules(queues, env.DEFAULT_TIMEZONE, { sweepEverySeconds: env.SWEEP_EVERY });
  log(
    `MediSlot worker started (email: ${email.name}, sms: mock): ${workers.map((w) => w.name).join(', ')}`,
  );

  return {
    // worker.close() stops taking new jobs and WAITS for the ones in progress
    // to finish, so a reminder isn't cut off half-way.
    async stop() {
      await Promise.allSettled(workers.map((w) => w.close()));
      await producer.close();
      await Promise.allSettled([db.destroy(), connection.quit()]);
      log('Worker stopped');
    },
  };
}
