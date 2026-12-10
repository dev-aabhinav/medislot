import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { createNoCache } from '../src/cache/availability-cache.ts';
import { createRecordingProducer } from '../src/jobs/producer.ts';
import { createDependencyChecks } from '../src/lib/dependencies.ts';
import { createRateLimiter } from '../src/middleware/rate-limit.ts';
import type { RateLimits } from '../src/middleware/rate-limit.ts';
import { useTestContext } from './helpers/context.ts';
import { api, smallDoctorDay } from './helpers/waitlist-day.ts';

// Rate limits on login, signup and booking, with tiny limits so tests are quick.

const ctx = useTestContext();
const LIMITS: RateLimits = {
  loginPerIp: { limit: 4, windowSeconds: 60 },
  loginPerEmail: { limit: 2, windowSeconds: 60 },
  signupPerIp: { limit: 2, windowSeconds: 60 },
  bookingPerUser: { limit: 3, windowSeconds: 60 },
  labPerUser: { limit: 2, windowSeconds: 60 },
  demoReset: { limit: 1, windowSeconds: 60 },
};

// A fresh limiter namespace per test, so counts never carry over.
function makeApp(trustProxyHops = 0) {
  return createApp({
    checks: createDependencyChecks(ctx.pool, ctx.redis),
    db: ctx.db,
    sessions: ctx.sessions,
    secureCookies: false,
    slotHorizonDays: 3,
    bookingStrategy: 'optimistic',
    jobs: createRecordingProducer(),
    queues: null,
    cache: createNoCache(),
    rateLimiter: createRateLimiter(ctx.redis, { prefix: `test-rl-${randomUUID()}` }),
    rateLimits: LIMITS,
    trustProxyHops,
  });
}

let app: ReturnType<typeof makeApp>;
beforeEach(() => {
  app = makeApp();
});

const login = (email: string, ip?: string) => {
  const r = request(app).post('/api/auth/login');
  if (ip) r.set('X-Forwarded-For', ip);
  return r.send({ email, password: 'wrong-password' });
};

describe('login', () => {
  it('limits attempts per email, with Retry-After', async () => {
    expect((await login('victim@example.com')).status).toBe(401);
    expect((await login('Victim@Example.com ')).status).toBe(401); // same account
    const third = await login('victim@example.com');
    expect(third.status).toBe(429);
    expect(third.body.error.code).toBe('RATE_LIMITED');
    expect(Number(third.headers['retry-after'])).toBeGreaterThan(0);
    expect(Number(third.headers['retry-after'])).toBeLessThanOrEqual(60);
    // A different account is not affected.
    expect((await login('someone.else@example.com')).status).toBe(401);
  });

  it('limits attempts per IP address across many emails', async () => {
    for (let i = 0; i < 4; i++) expect((await login(`u${i}@example.com`)).status).toBe(401);
    expect((await login('u99@example.com')).status).toBe(429);
  });

  it('ignores X-Forwarded-For unless the proxy is trusted (no dodging by fake headers)', async () => {
    for (let i = 0; i < 4; i++) await login(`a${i}@example.com`, `10.0.0.${i}`);
    expect((await login('a9@example.com', '10.0.0.9')).status).toBe(429);

    // Behind one trusted proxy, the header is the real client: separate buckets.
    app = makeApp(1);
    for (let i = 0; i < 4; i++) await login(`b${i}@example.com`, '10.0.0.1');
    expect((await login('b9@example.com', '10.0.0.2')).status).toBe(401);
  });
});

describe('signup', () => {
  it('limits account creation per IP', async () => {
    const signup = () =>
      request(app)
        .post('/api/auth/signup')
        .send({
          email: `${randomUUID()}@example.com`,
          password: 'long-enough-pw',
          fullName: 'New Patient',
        });
    expect((await signup()).status).toBe(201);
    expect((await signup()).status).toBe(201);
    expect((await signup()).status).toBe(429);
  });
});

describe('booking', () => {
  it('limits state-changing booking requests per patient, not reads, not other patients', async () => {
    const day = await smallDoctorDay(ctx.db, ctx.sessions, 2);
    const http = api(app);
    const [p1, p2] = day.patients as [{ cookie: string }, { cookie: string }, ...unknown[]];
    const hold = (cookie: string) =>
      http.post('/api/bookings/holds', cookie, { slotId: day.slots[0] });
    const statuses = [];
    for (let i = 0; i < 4; i++) statuses.push((await hold(p1.cookie)).status);
    // 1 success, 2 "taken" (it's their own hold), then refused.
    expect(statuses).toEqual([201, 409, 409, 429]);
    expect((await http.get('/api/bookings/appointments', p1.cookie)).status).toBe(200);
    expect((await hold(p2.cookie)).status).toBe(409); // p2 has their own budget
  });
});

describe('the limiter itself', () => {
  it('is atomic: 20 simultaneous requests with limit 5 → exactly 5 allowed', async () => {
    const limiter = createRateLimiter(ctx.redis, { prefix: `t-${randomUUID()}` });
    const results = await Promise.all(
      Array.from({ length: 20 }, () => limiter.hit('k', { limit: 5, windowSeconds: 60 })),
    );
    expect(results.filter((r) => r.allowed)).toHaveLength(5);
  });

  it('slides: requests are allowed again once old ones leave the window', async () => {
    const limiter = createRateLimiter(ctx.redis, { prefix: `t-${randomUUID()}` });
    const rule = { limit: 2, windowSeconds: 1 };
    expect((await limiter.hit('k', rule)).allowed).toBe(true);
    expect((await limiter.hit('k', rule)).allowed).toBe(true);
    const refused = await limiter.hit('k', rule);
    expect(refused.allowed).toBe(false);
    expect(refused.retryAfterMs).toBeGreaterThan(0);
    expect(refused.retryAfterMs).toBeLessThanOrEqual(1000);
    await new Promise((r) => setTimeout(r, 1050));
    expect((await limiter.hit('k', rule)).allowed).toBe(true);
  });

  it('fails open when Redis is down', async () => {
    const dead = new Redis('redis://127.0.0.1:1', {
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 0,
      retryStrategy: () => null,
    });
    const logs: string[] = [];
    const limiter = createRateLimiter(dead, { log: (m) => logs.push(m) });
    expect((await limiter.hit('k', { limit: 1, windowSeconds: 60 })).allowed).toBe(true);
    expect(logs[0]).toMatch(/rate-limit\] skipped/);
    dead.disconnect();
  });
});
