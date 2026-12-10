import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import type { DependencyChecks } from '../src/lib/dependencies.ts';

// Unit tests: fake checks, no real database. Fast and deterministic.

const ok = () => Promise.resolve();
const fail = () => Promise.reject(new Error('connection refused'));
const hang = () => new Promise(() => {}); // never resolves

function appWith(checks: Partial<DependencyChecks>) {
  return createApp({ checks: { database: ok, redis: ok, ...checks } });
}

describe('GET /api/health/live', () => {
  it('returns 200 even when dependencies are down', async () => {
    const res = await request(appWith({ database: fail, redis: fail })).get('/api/health/live');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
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
