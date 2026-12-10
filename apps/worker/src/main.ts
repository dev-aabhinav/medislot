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
import { loadWorkerEnv } from './env.ts';
import { registerSchedules } from './schedules.ts';
import { createWorkers } from './workers.ts';

// Worker entry point. It runs as a SEPARATE process from the API, so a slow
// email or a burst of reminder jobs can never slow down a booking request,
// and each side can be scaled on its own. The job logic itself lives in the
// API package (@medislot/api/jobs), next to the booking code it uses.

const env = loadWorkerEnv();

// BullMQ workers wait on Redis with blocking commands that can take a long
// time. maxRetriesPerRequest: null tells ioredis never to give up on them;
// BullMQ requires this setting for workers.
const connection = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
const db = createDatabase(createDbPool(env.DATABASE_URL, 5));
// Jobs queue follow-up jobs too (an expired offer → promote the next patient).
const queues = createQueues(connection);
const producer = createJobProducer(queues);
const email = env.MAILPIT_URL
  ? createMailpitSender(env.MAILPIT_URL, env.EMAIL_FROM)
  : createConsoleEmailSender();
const notifier = createNotifier({ db, email, sms: createMockSmsSender() });

const workers = createWorkers({
  connection,
  processors: createProcessors({
    db,
    producer,
    notifier,
    slotHorizonDays: env.SLOT_HORIZON_DAYS,
    // Same Redis keys as the API's cache, so a job's invalidation wipes what the API serves.
    cache: createAvailabilityCache(connection),
  }),
});
await registerSchedules(queues, env.DEFAULT_TIMEZONE);
console.log(
  `MediSlot worker started (email: ${email.name}, sms: mock): ${workers.map((w) => w.name).join(', ')}`,
);

// Graceful shutdown. Platforms send SIGTERM before stopping a container.
// worker.close() stops taking new jobs and WAITS for the ones in progress to
// finish, so a reminder isn't cut off half-way. If something hangs, exit
// after 30s anyway: the unfinished job's lock expires and another worker
// re-runs it (that's why every handler is idempotent).
let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal} received, finishing in-progress jobs...`);
  setTimeout(() => process.exit(1), 30_000).unref();
  await Promise.allSettled(workers.map((w) => w.close()));
  await producer.close();
  await Promise.allSettled([db.destroy(), connection.quit()]);
  console.log('Worker stopped');
  process.exit(0);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
