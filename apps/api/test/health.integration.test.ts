import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { useTestContext } from './helpers/context.ts';

// Integration test: real Postgres and Redis (from docker compose locally,
// service containers in CI). Proves the real checks work, not just the fakes.
const ctx = useTestContext();

describe('readiness against real services', () => {
  it('reports database and redis as up', async () => {
    const res = await request(ctx.app).get('/api/health/ready');
    expect(res.body).toEqual({ status: 'ok', checks: { database: 'up', redis: 'up' } });
    expect(res.status).toBe(200);
  });

  it('confirms the database session runs in UTC', async () => {
    const { rows } = await ctx.pool.query<{ TimeZone: string }>('SHOW TIME ZONE');
    expect(rows[0]?.TimeZone).toBe('UTC');
  });
});
