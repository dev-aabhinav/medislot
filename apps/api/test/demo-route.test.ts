import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { createNoCache } from '../src/cache/availability-cache.ts';
import { createRecordingProducer } from '../src/jobs/producer.ts';
import { createDependencyChecks } from '../src/lib/dependencies.ts';
import { createSessionStore } from '../src/lib/sessions.ts';
import { createRateLimiter, NO_RATE_LIMITS } from '../src/middleware/rate-limit.ts';
import { useTestContext } from './helpers/context.ts';
import { createPatient } from './helpers/fixtures.ts';

// The public demo's "Reset demo data" button (routes/demo.ts).

const ctx = useTestContext();

function appWith(demoReset: boolean, resetLimit = 1) {
  return createApp({
    checks: createDependencyChecks(ctx.pool, ctx.redis),
    db: ctx.db,
    sessions: createSessionStore(ctx.redis),
    secureCookies: false,
    slotHorizonDays: 2,
    bookingStrategy: 'optimistic',
    jobs: createRecordingProducer(),
    queues: null,
    cache: createNoCache(),
    // A fresh prefix per app, so the global budget starts empty in each test.
    rateLimiter: createRateLimiter(ctx.redis, { prefix: `test-demo-${randomUUID()}` }),
    rateLimits: { ...NO_RATE_LIMITS, demoReset: { limit: resetLimit, windowSeconds: 600 } },
    demoReset,
  });
}

const userExists = async (id: string) =>
  Boolean(await ctx.db.selectFrom('users').select('id').where('id', '=', id).executeTakeFirst());

describe('demo reset button', () => {
  it('does not exist unless DEMO_RESET_BUTTON is on', async () => {
    const app = appWith(false);
    expect((await request(app).get('/api/demo')).body).toEqual({ resetEnabled: false });
    const visitor = await createPatient(ctx.db);
    expect((await request(app).post('/api/demo/reset').send({})).status).toBe(404);
    expect(await userExists(visitor.id)).toBe(true);
  });

  it('wipes visitor data, reloads the fake demo data and clears the caller cookie', async () => {
    const app = appWith(true);
    expect((await request(app).get('/api/demo')).body).toEqual({ resetEnabled: true });
    const visitor = await createPatient(ctx.db);
    // A plain cross-site form post (not JSON) is refused before anything happens.
    const form = await request(app).post('/api/demo/reset').type('form').send('x=1');
    expect(form.status).toBe(415);
    expect(await userExists(visitor.id)).toBe(true);

    const res = await request(app).post('/api/demo/reset').send({});
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ reset: true, doctors: 8 });
    expect(String(res.headers['set-cookie'])).toMatch(/medislot_session=;/);
    expect(await userExists(visitor.id)).toBe(false);
  });

  it('can be pressed once per window for the whole site, whoever presses it', async () => {
    const app = appWith(true, 1);
    expect((await request(app).post('/api/demo/reset').send({})).status).toBe(200);
    const second = await request(app)
      .post('/api/demo/reset')
      .set('X-Forwarded-For', '203.0.113.9')
      .send({});
    expect(second.status).toBe(429);
    expect(second.headers['retry-after']).toBeDefined();
  });
});
