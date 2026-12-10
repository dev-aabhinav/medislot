import { Queue, QueueEvents } from 'bullmq';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { QUEUE_NAMES } from '../src/queues.ts';
import { createSystemWorker } from '../src/system-worker.ts';

// Real Redis: proves a job really travels queue -> worker -> result.

const url = process.env.REDIS_URL ?? 'redis://localhost:6379';
const connection = new Redis(url, { maxRetriesPerRequest: null });
const queue = new Queue(QUEUE_NAMES.system, { connection });
const events = new QueueEvents(QUEUE_NAMES.system, { connection: { url } });
const worker = createSystemWorker(connection);

beforeAll(async () => {
  await events.waitUntilReady();
});

afterAll(async () => {
  await worker.close();
  await events.close();
  await queue.obliterate({ force: true }); // leave Redis clean for the next run
  await queue.close();
  await connection.quit();
});

describe('system worker', () => {
  it('processes a ping job and returns pong', async () => {
    const job = await queue.add('ping', {});
    await expect(job.waitUntilFinished(events)).resolves.toBe('pong');
  });

  it('fails unknown jobs instead of dropping them', async () => {
    const job = await queue.add('mystery', {}, { attempts: 1 });
    await expect(job.waitUntilFinished(events)).rejects.toThrow(/Unknown system job/);
  });
});
