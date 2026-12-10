import { randomUUID } from 'node:crypto';
import { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { createNoCache } from '../src/cache/availability-cache.ts';
import { createRateLimiter, NO_RATE_LIMITS } from '../src/middleware/rate-limit.ts';
import { createDependencyChecks } from '../src/lib/dependencies.ts';
import { createQueues, createRecordingProducer } from '../src/jobs/producer.ts';
import { useTestContext } from './helpers/context.ts';
import { redisUrl } from './helpers/urls.ts';

// The admin "failed jobs" view and retry, against real BullMQ queues in Redis
// (under a unique prefix so nothing else sees them).

const ctx = useTestContext();
const prefix = `test-${randomUUID()}`;
const connection = new Redis(redisUrl(), { maxRetriesPerRequest: null });
const queues = createQueues(connection, prefix);
const app = createApp({
  checks: createDependencyChecks(ctx.pool, ctx.redis),
  db: ctx.db,
  sessions: ctx.sessions,
  secureCookies: false,
  slotHorizonDays: 14,
  bookingStrategy: 'optimistic',
  jobs: createRecordingProducer(),
  queues,
  cache: createNoCache(),
  rateLimiter: createRateLimiter(ctx.redis, { prefix: `test-rl-${randomUUID()}` }),
  rateLimits: NO_RATE_LIMITS,
});

afterAll(async () => {
  await Promise.all(Object.values(queues).map((q) => q.obliterate({ force: true })));
  await Promise.all(Object.values(queues).map((q) => q.close()));
  await connection.quit();
});

async function loginAs(role: 'clinic_admin' | 'patient') {
  const user = await ctx.db
    .insertInto('users')
    .values({
      email: `${role}.${randomUUID()}@example.com`,
      password_hash: 'x',
      full_name: 'T',
      role,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return `medislot_session=${await ctx.sessions.create({ userId: user.id })}`;
}

let admin: string;
let failedJobId: string;

beforeEach(async () => {
  admin = await loginAs('clinic_admin');
  await queues.holds.obliterate({ force: true });
  // Make one job fail for real: a worker whose processor always throws.
  const job = await queues.holds.add('expire-hold', { holdId: randomUUID() }, { attempts: 1 });
  failedJobId = job.id!;
  const worker = new Worker(
    'holds',
    async () => {
      throw new Error('database unreachable');
    },
    { connection, prefix },
  );
  while ((await job.getState()) !== 'failed') await new Promise((r) => setTimeout(r, 50));
  await worker.close();
});

describe('GET /api/admin/failed-jobs', () => {
  it('lists failed jobs with their reason and attempts', async () => {
    const res = await request(app).get('/api/admin/failed-jobs').set('Cookie', admin);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(res.body.jobs[0]).toMatchObject({
      queue: 'holds',
      id: failedJobId,
      name: 'expire-hold',
      failedReason: 'database unreachable',
      attemptsMade: 1,
    });
  });

  it('is for admins only', async () => {
    const res = await request(app)
      .get('/api/admin/failed-jobs')
      .set('Cookie', await loginAs('patient'));
    expect(res.status).toBe(403);
  });

  it('answers 503 when the queues are not configured', async () => {
    const res = await request(ctx.app).get('/api/admin/failed-jobs').set('Cookie', admin);
    expect(res.status).toBe(503);
  });
});

describe('POST /api/admin/failed-jobs/:queue/:id/retry', () => {
  it('moves the job back to the queue', async () => {
    const res = await request(app)
      .post(`/api/admin/failed-jobs/holds/${failedJobId}/retry`)
      .set('Cookie', admin);
    expect(res.status).toBe(202);
    expect(await (await queues.holds.getJob(failedJobId))!.getState()).toBe('waiting');
    // Retrying again: it isn't failed any more.
    const again = await request(app)
      .post(`/api/admin/failed-jobs/holds/${failedJobId}/retry`)
      .set('Cookie', admin);
    expect(again.status).toBe(409);
  });

  it('404 for an unknown job, 400 for an unknown queue', async () => {
    const missing = await request(app)
      .post('/api/admin/failed-jobs/holds/nope/retry')
      .set('Cookie', admin);
    expect(missing.status).toBe(404);
    const badQueue = await request(app)
      .post(`/api/admin/failed-jobs/nonsense/${failedJobId}/retry`)
      .set('Cookie', admin);
    expect(badQueue.status).toBe(400);
  });
});
