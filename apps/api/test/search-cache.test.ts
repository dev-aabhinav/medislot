import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { createNoCache } from '../src/cache/availability-cache.ts';
import { createSearchCache } from '../src/cache/search-cache.ts';
import { createRecordingProducer } from '../src/jobs/producer.ts';
import { createDependencyChecks } from '../src/lib/dependencies.ts';
import { createNoRateLimiter, NO_RATE_LIMITS } from '../src/middleware/rate-limit.ts';
import { useTestContext } from './helpers/context.ts';

// M7: the short-lived doctor-search cache. TTL only (no invalidation), so the
// tests check: same filters → one Postgres query, expiry, and failing open.

const ctx = useTestContext();

describe('search cache', () => {
  it('serves the same filters (in any order) from the cache', async () => {
    const cache = createSearchCache(ctx.redis, { ttlSeconds: 30, prefix: `t-${randomUUID()}` });
    let loads = 0;
    const load = async () => ({ n: ++loads });
    expect(await cache.getOrLoad({ specialty: 'GP', limit: 20 }, load)).toEqual({
      value: { n: 1 },
      hit: false,
    });
    // Same filters, other order, plus an empty one: same key.
    expect(await cache.getOrLoad({ limit: 20, q: undefined, specialty: 'GP' }, load)).toEqual({
      value: { n: 1 },
      hit: true,
    });
    // Different filters: a new query.
    expect((await cache.getOrLoad({ specialty: 'ENT', limit: 20 }, load)).hit).toBe(false);
    expect(loads).toBe(2);
  });

  it('expires after its TTL', async () => {
    const cache = createSearchCache(ctx.redis, { ttlSeconds: 1, prefix: `t-${randomUUID()}` });
    let loads = 0;
    const load = async () => ++loads;
    await cache.getOrLoad({ a: 1 }, load);
    await new Promise((r) => setTimeout(r, 1100));
    expect(await cache.getOrLoad({ a: 1 }, load)).toEqual({ value: 2, hit: false });
  });

  it('falls back to Postgres when Redis is down', async () => {
    const dead = new Redis('redis://127.0.0.1:1', {
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 0,
      retryStrategy: () => null,
    });
    const logs: string[] = [];
    const cache = createSearchCache(dead, { ttlSeconds: 5, log: (m) => logs.push(m) });
    expect(await cache.getOrLoad({ a: 1 }, async () => 'from postgres')).toEqual({
      value: 'from postgres',
      hit: false,
    });
    expect(logs.length).toBeGreaterThan(0);
    dead.disconnect();
  });

  it('GET /api/doctors says MISS then HIT', async () => {
    const app = createApp({
      checks: createDependencyChecks(ctx.pool, ctx.redis),
      db: ctx.db,
      sessions: ctx.sessions,
      secureCookies: false,
      slotHorizonDays: 3,
      bookingStrategy: 'optimistic',
      jobs: createRecordingProducer(),
      queues: null,
      cache: createNoCache(),
      searchCache: createSearchCache(ctx.redis, { ttlSeconds: 30, prefix: `t-${randomUUID()}` }),
      rateLimiter: createNoRateLimiter(),
      rateLimits: NO_RATE_LIMITS,
    });
    const first = await request(app).get('/api/doctors?limit=5');
    const second = await request(app).get('/api/doctors?limit=5');
    expect(first.headers['x-cache']).toBe('MISS');
    expect(second.headers['x-cache']).toBe('HIT');
    expect(second.body).toEqual(first.body);
  });
});
