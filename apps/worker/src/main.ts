import { Redis } from 'ioredis';
import { z } from 'zod';
import { createSystemWorker } from './system-worker.ts';

// Worker entry point. It runs as a SEPARATE process from the API, so a slow
// email or a burst of reminder jobs can never slow down a booking request,
// and each side can be scaled on its own.

const { REDIS_URL } = z.object({ REDIS_URL: z.url({ protocol: /^rediss?$/ }) }).parse(process.env);

// BullMQ workers wait on Redis with blocking commands that can take a long
// time. maxRetriesPerRequest: null tells ioredis never to give up on them;
// BullMQ requires this setting for workers.
const connection = new Redis(REDIS_URL, { maxRetriesPerRequest: null });

const workers = [createSystemWorker(connection)];

for (const worker of workers) {
  worker.on('failed', (job, err) => {
    console.error(`[${worker.name}] job ${job?.name}#${job?.id} failed: ${err.message}`);
  });
}
console.log(`MediSlot worker started: ${workers.map((w) => w.name).join(', ')}`);

// Graceful shutdown: worker.close() waits for jobs already in progress to
// finish and stops taking new ones. A job cut off mid-way would be retried
// later, but finishing it cleanly is better (e.g. not sending a reminder twice).
let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal} received, finishing in-progress jobs...`);
  setTimeout(() => process.exit(1), 30_000).unref();
  await Promise.allSettled(workers.map((w) => w.close()));
  await connection.quit();
  console.log('Worker stopped');
  process.exit(0);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
