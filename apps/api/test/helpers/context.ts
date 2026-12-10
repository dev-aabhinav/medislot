import { sql } from 'kysely';
import { afterAll, beforeEach } from 'vitest';
import { createApp } from '../../src/app.ts';
import { createDatabase } from '../../src/db/database.ts';
import { randomUUID } from 'node:crypto';
import { createNoCache } from '../../src/cache/availability-cache.ts';
import { createRecordingProducer } from '../../src/jobs/producer.ts';
import { createRateLimiter, NO_RATE_LIMITS } from '../../src/middleware/rate-limit.ts';
import { createDbPool, createDependencyChecks, createRedis } from '../../src/lib/dependencies.ts';
import { createSessionStore } from '../../src/lib/sessions.ts';
import { redisUrl, testDatabaseUrl } from './urls.ts';

// Everything an integration test file needs: the real app wired to the test
// database and Redis. Every table is emptied before each test, so tests can't
// affect each other's results.
export function useTestContext() {
  const pool = createDbPool(testDatabaseUrl());
  const redis = createRedis(redisUrl());
  const db = createDatabase(pool);
  const sessions = createSessionStore(redis);
  // Records which jobs would be queued, so booking tests can check them
  // without running a worker. Job handlers are tested on their own.
  const jobs = createRecordingProducer();
  const app = createApp({
    checks: createDependencyChecks(pool, redis),
    db,
    sessions,
    secureCookies: false,
    slotHorizonDays: 14,
    bookingStrategy: 'optimistic',
    jobs,
    queues: null,
    // Most tests change rows directly with SQL and then read them back, so
    // caching is off here; cache.test.ts and rate-limit.test.ts build their
    // own app with the real cache and real limits.
    cache: createNoCache(),
    rateLimiter: createRateLimiter(redis, { prefix: `test-rl-${randomUUID()}` }),
    rateLimits: NO_RATE_LIMITS,
  });

  beforeEach(async () => {
    jobs.calls.length = 0;
    await sql`TRUNCATE users, clinics, idempotency_keys RESTART IDENTITY CASCADE`.execute(db);
  });

  afterAll(async () => {
    await Promise.allSettled([db.destroy(), redis.quit()]);
  });

  return { app, db, pool, redis, sessions, jobs };
}
