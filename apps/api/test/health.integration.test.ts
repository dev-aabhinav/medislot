import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { createDbPool, createDependencyChecks, createRedis } from '../src/lib/dependencies.ts';

// Integration test: real Postgres and Redis (from docker compose locally,
// service containers in CI). Proves the real checks work, not just the fakes.

const pool = createDbPool(
  process.env.DATABASE_URL ?? 'postgres://medislot:medislot@localhost:5432/medislot',
);
const redis = createRedis(process.env.REDIS_URL ?? 'redis://localhost:6379');

afterAll(async () => {
  await Promise.allSettled([pool.end(), redis.quit()]);
});

describe('readiness against real services', () => {
  it('reports database and redis as up', async () => {
    const app = createApp({ checks: createDependencyChecks(pool, redis) });
    const res = await request(app).get('/api/health/ready');
    expect(res.body).toEqual({ status: 'ok', checks: { database: 'up', redis: 'up' } });
    expect(res.status).toBe(200);
  });

  it('confirms the database session runs in UTC', async () => {
    const { rows } = await pool.query<{ TimeZone: string }>('SHOW TIME ZONE');
    expect(rows[0]?.TimeZone).toBe('UTC');
  });
});
