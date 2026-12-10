import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import request from 'supertest';
import { sql } from 'kysely';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { createAvailabilityCache } from '../src/cache/availability-cache.ts';
import { expireHold } from '../src/jobs/handlers.ts';
import { createRecordingProducer } from '../src/jobs/producer.ts';
import { createDependencyChecks } from '../src/lib/dependencies.ts';
import { createRateLimiter, NO_RATE_LIMITS } from '../src/middleware/rate-limit.ts';
import { createMemoryEmailSender } from '../src/notifications/email.ts';
import { createNotifier } from '../src/notifications/notifier.ts';
import { createMockSmsSender } from '../src/notifications/sms.ts';
import { useTestContext } from './helpers/context.ts';
import { api, smallDoctorDay } from './helpers/waitlist-day.ts';

// The availability cache: hits and misses, and that EVERY way a slot can
// change wipes the cached answer, so nobody is shown stale availability.

const ctx = useTestContext();
const cache = createAvailabilityCache(ctx.redis, { prefix: `test-avail-${randomUUID()}` });
const app = createApp({
  checks: createDependencyChecks(ctx.pool, ctx.redis),
  db: ctx.db,
  sessions: ctx.sessions,
  secureCookies: false,
  slotHorizonDays: 3,
  bookingStrategy: 'optimistic',
  jobs: createRecordingProducer(),
  queues: null,
  cache,
  rateLimiter: createRateLimiter(ctx.redis, { prefix: `test-rl-${randomUUID()}` }),
  rateLimits: NO_RATE_LIMITS,
});
const http = api(app);
let day: Awaited<ReturnType<typeof smallDoctorDay>>;
let patient: { id: string; cookie: string };

beforeEach(async () => {
  day = await smallDoctorDay(ctx.db, ctx.sessions, 2);
  patient = day.patients[0]!;
  cache.resetStats();
});

async function availability() {
  const res = await request(app).get(`/api/doctors/${day.doctorId}/availability?date=${day.date}`);
  expect(res.status).toBe(200);
  const free = res.body.slots
    .filter((s: { available: boolean }) => s.available)
    .map((s: { id: string }) => s.id);
  return { cache: res.headers['x-cache'], free, body: res.body };
}

// Read twice so the answer is cached, then prove the change wiped it.
async function primed() {
  await availability();
  expect((await availability()).cache).toBe('HIT');
}

describe('cache-aside', () => {
  it('misses once, then serves the same answer from Redis', async () => {
    const first = await availability();
    const second = await availability();
    expect([first.cache, second.cache]).toEqual(['MISS', 'HIT']);
    expect(second.body).toEqual(first.body);
    expect(cache.stats()).toMatchObject({ hits: 1, misses: 1, hitRate: 0.5 });
  });

  it('does not cache an unknown doctor (404 every time)', async () => {
    const url = `/api/doctors/${randomUUID()}/availability?date=${day.date}`;
    expect((await request(app).get(url)).status).toBe(404);
    expect((await request(app).get(url)).status).toBe(404);
    expect(cache.stats().hits).toBe(0);
  });

  it('entries expire after the TTL even with no invalidation', async () => {
    const short = createAvailabilityCache(ctx.redis, {
      prefix: `t-${randomUUID()}`,
      ttlSeconds: 1,
    });
    const load = async () => 'value';
    expect((await short.getOrLoad('d', '2030-01-01', load)).hit).toBe(false);
    expect((await short.getOrLoad('d', '2030-01-01', load)).hit).toBe(true);
    await new Promise((r) => setTimeout(r, 1100));
    expect((await short.getOrLoad('d', '2030-01-01', load)).hit).toBe(false);
  });
});

describe('invalidation: every change wipes the doctor', () => {
  it('a hold', async () => {
    await primed();
    await http.post('/api/bookings/holds', patient.cookie, { slotId: day.slots[0] });
    const after = await availability();
    expect(after.cache).toBe('MISS');
    expect(after.free).toEqual([day.slots[1]]);
  });

  it('releasing a hold', async () => {
    const h = await http.post('/api/bookings/holds', patient.cookie, { slotId: day.slots[0] });
    await primed();
    await http.del(`/api/bookings/holds/${h.body.hold.id}`, patient.cookie);
    expect((await availability()).free).toEqual(day.slots);
  });

  it('cancelling', async () => {
    const appt = await http.book(patient.cookie, day.slots[0]!);
    await primed();
    await http.post(`/api/bookings/appointments/${appt.id}/cancel`, patient.cookie);
    expect((await availability()).free).toEqual(day.slots);
  });

  it('rescheduling (old slot freed, new slot taken)', async () => {
    const appt = await http.book(patient.cookie, day.slots[0]!);
    await primed();
    const res = await http.post(
      `/api/bookings/appointments/${appt.id}/reschedule`,
      patient.cookie,
      {
        newSlotId: day.slots[1],
      },
    );
    expect(res.status).toBe(201);
    expect((await availability()).free).toEqual([day.slots[0]]);
  });

  it('the doctor changing their schedule', async () => {
    await primed();
    const res = await request(app)
      .put('/api/doctor/schedule')
      .set('Cookie', day.doctorCookie)
      .send({ blocks: [] });
    expect(res.status).toBe(200);
    const after = await availability();
    expect(after.cache).toBe('MISS');
    expect(after.body.slots).toEqual([]);
  });

  it('the hold-expiry job', async () => {
    const h = await http.post('/api/bookings/holds', patient.cookie, { slotId: day.slots[0] });
    await primed();
    await sql`UPDATE slot_holds SET expires_at = now() - interval '1 second' WHERE id = ${h.body.hold.id}`.execute(
      ctx.db,
    );
    // The SQL change above is invisible to the cache (still HIT)...
    expect((await availability()).free).toEqual([day.slots[1]]);
    // ...until the job runs, which wipes it like the API does.
    await expireHold(
      {
        db: ctx.db,
        producer: createRecordingProducer(),
        notifier: createNotifier({
          db: ctx.db,
          email: createMemoryEmailSender(),
          sms: createMockSmsSender(null),
        }),
        slotHorizonDays: 3,
        cache,
      },
      h.body.hold.id,
    );
    expect((await availability()).free).toEqual(day.slots);
  });

  it('only the affected doctor is wiped', async () => {
    const other = await smallDoctorDay(ctx.db, ctx.sessions, 0);
    const url = `/api/doctors/${other.doctorId}/availability?date=${other.date}`;
    await request(app).get(url);
    await http.post('/api/bookings/holds', patient.cookie, { slotId: day.slots[0] });
    expect((await request(app).get(url)).headers['x-cache']).toBe('HIT');
  });
});

describe('the cache-aside race', () => {
  it('a read that started before a write cannot put stale data back', async () => {
    const c = createAvailabilityCache(ctx.redis, { prefix: `race-${randomUUID()}` });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    // 1. A reader starts: reads the version, then its database query is slow.
    const slowRead = c.getOrLoad('doc-1', '2030-01-01', async () => {
      await gate;
      return 'OLD data (read before the booking)';
    });
    await new Promise((r) => setTimeout(r, 20));
    // 2. Meanwhile a booking commits and invalidates.
    await c.invalidateDoctors(['doc-1']);
    // 3. The slow reader finishes and stores its old answer...
    release();
    await slowRead;
    // ...under the OLD version, so the next reader misses and loads fresh data.
    const next = await c.getOrLoad('doc-1', '2030-01-01', async () => 'NEW data');
    expect(next).toEqual({ value: 'NEW data', hit: false });
  });
});

describe('when Redis is down', () => {
  it('falls back to Postgres: slower, never wrong, never an error', async () => {
    const dead = new Redis('redis://127.0.0.1:1', {
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 0,
      retryStrategy: () => null,
    });
    const logs: string[] = [];
    const broken = createAvailabilityCache(dead, { log: (m) => logs.push(m) });
    const result = await broken.getOrLoad('d', '2030-01-01', async () => 'from postgres');
    expect(result).toEqual({ value: 'from postgres', hit: false });
    await broken.invalidateDoctors(['d']); // must not throw either
    expect(broken.stats().errors).toBe(2);
    expect(logs[0]).toMatch(/read skipped/);
    dead.disconnect();
  });
});

describe('GET /api/admin/cache-stats', () => {
  it('reports hits, misses and the hit rate', async () => {
    await availability();
    await availability();
    await availability();
    const admin = await ctx.db
      .insertInto('users')
      .values({
        email: `admin.${randomUUID()}@example.com`,
        password_hash: 'x',
        full_name: 'A',
        role: 'clinic_admin',
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const cookie = `medislot_session=${await ctx.sessions.create({ userId: admin.id })}`;
    const res = await request(app).get('/api/admin/cache-stats').set('Cookie', cookie);
    expect(res.body.availability).toMatchObject({ hits: 2, misses: 1 });
    expect(res.body.availability.hitRate).toBeCloseTo(2 / 3);
  });
});
