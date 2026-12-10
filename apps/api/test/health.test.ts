import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import type { DB } from '../src/db/database.ts';
import { createNoCache } from '../src/cache/availability-cache.ts';
import { createRecordingProducer } from '../src/jobs/producer.ts';
import { NO_RATE_LIMITS } from '../src/middleware/rate-limit.ts';
import type { RateLimiter } from '../src/middleware/rate-limit.ts';
import type { DependencyChecks } from '../src/lib/dependencies.ts';
import type { SessionStore } from '../src/lib/sessions.ts';

// Unit tests: fake checks, no real database. Fast and deterministic.

const ok = () => Promise.resolve();
const fail = () => Promise.reject(new Error('connection refused'));
const hang = () => new Promise(() => {}); // never resolves

// Health routes never touch db or sessions, so empty stand-ins are enough.
function appWith(checks: Partial<DependencyChecks>) {
  return createApp({
    checks: { database: ok, redis: ok, ...checks },
    db: {} as DB,
    sessions: {} as SessionStore,
    secureCookies: false,
    slotHorizonDays: 14,
    bookingStrategy: 'optimistic',
    jobs: createRecordingProducer(),
    queues: null,
    cache: createNoCache(),
    rateLimiter: {} as RateLimiter,
    rateLimits: NO_RATE_LIMITS,
  });
}

describe('GET /api/health/live', () => {
  it('returns 200 even when dependencies are down', async () => {
    const res = await request(appWith({ database: fail, redis: fail })).get('/api/health/live');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', commit: expect.any(String) });
  });
});

describe('GET /api/health/ready', () => {
  it('returns 200 when database and redis are up', async () => {
    const res = await request(appWith({})).get('/api/health/ready');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', checks: { database: 'up', redis: 'up' } });
  });

  it('returns 503 and names the failing dependency', async () => {
    const res = await request(appWith({ database: fail })).get('/api/health/ready');
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: 'degraded', checks: { database: 'down', redis: 'up' } });
  });

  it('treats a hung dependency as down instead of hanging', async () => {
    const started = Date.now();
    const res = await request(appWith({ redis: hang })).get('/api/health/ready');
    expect(res.status).toBe(503);
    expect(res.body.checks.redis).toBe('down');
    expect(Date.now() - started).toBeLessThan(3_000);
  });
});

describe('unknown routes', () => {
  it('rejects malformed JSON with 400, not 500', async () => {
    const res = await request(appWith({}))
      .post('/api/health/live')
      .set('Content-Type', 'application/json')
      .send('{"oops"');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_JSON');
  });

  it('returns a JSON 404', async () => {
    const res = await request(appWith({})).get('/api/nope');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });

  it('does not reveal the framework', async () => {
    const res = await request(appWith({})).get('/api/health/live');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });
});
