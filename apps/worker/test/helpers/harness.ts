import { QueueEvents } from 'bullmq';
import type { Job } from 'bullmq';
import { Redis } from 'ioredis';
import {
  createNoCache,
  createDatabase,
  createDbPool,
  createJobProducer,
  createMemoryEmailSender,
  createMockSmsSender,
  createNotifier,
  createProcessors,
  createQueues,
} from '@medislot/api/jobs';
import type { EmailSender, QueueName } from '@medislot/api/jobs';
import { createWorkers } from '../../src/workers.ts';
import type { WorkerTuning } from '../../src/workers.ts';
import { redisUrl, uniquePrefix, workerTestDatabaseUrl } from './env.ts';

// Real Redis + real worker test database, with a unique queue prefix.
export function createHarness() {
  const prefix = uniquePrefix();
  const connection = new Redis(redisUrl(), { maxRetriesPerRequest: null });
  const db = createDatabase(createDbPool(workerTestDatabaseUrl(), 5));
  const queues = createQueues(connection, prefix);
  const producer = createJobProducer(queues);
  const events: QueueEvents[] = [];
  const workers: ReturnType<typeof createWorkers> = [];

  return {
    prefix,
    db,
    queues,
    startWorkers(email: EmailSender = createMemoryEmailSender(), tuning?: WorkerTuning) {
      const notifier = createNotifier({ db, email, sms: createMockSmsSender(null) });
      const started = createWorkers({
        connection,
        prefix,
        processors: createProcessors({
          db,
          producer,
          notifier,
          slotHorizonDays: 3,
          cache: createNoCache(),
        }),
        tuning,
        log: () => {},
      });
      workers.push(...started);
      return started;
    },
    async events(queue: QueueName) {
      const e = new QueueEvents(queue, { connection: { url: redisUrl() }, prefix });
      await e.waitUntilReady();
      events.push(e);
      return e;
    },
    // Poll until the job reaches a final state (completed or failed).
    async settled(job: Job, timeoutMs = 15_000) {
      const end = Date.now() + timeoutMs;
      while (Date.now() < end) {
        const state = await job.getState();
        if (state === 'completed' || state === 'failed') return state;
        await new Promise((r) => setTimeout(r, 100));
      }
      throw new Error(`job ${job.id} did not settle`);
    },
    async close() {
      await Promise.allSettled(workers.map((w) => w.close()));
      await Promise.allSettled(events.map((e) => e.close()));
      await Promise.allSettled(Object.values(queues).map((q) => q.obliterate({ force: true })));
      await producer.close();
      await Promise.allSettled([db.destroy(), connection.quit()]);
    },
  };
}
