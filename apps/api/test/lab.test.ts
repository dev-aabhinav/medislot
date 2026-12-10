import request from 'supertest';
import { sql } from 'kysely';
import { beforeEach, describe, expect, it } from 'vitest';
import type { LabEvent } from '@medislot/shared';
import { useTestContext } from './helpers/context.ts';
import { api, smallDoctorDay } from './helpers/waitlist-day.ts';

// Concurrency Lab: a real storm on a real slot, results streamed as NDJSON,
// exactly one winner proven from the database, and the slot left free.

const ctx = useTestContext();
const http = api(ctx.app);
let day: Awaited<ReturnType<typeof smallDoctorDay>>;

beforeEach(async () => {
  day = await smallDoctorDay(ctx.db, ctx.sessions, 1);
});

async function run(body: object) {
  const res = await request(ctx.app)
    .post('/api/lab/runs')
    .set('Cookie', day.patients[0]!.cookie)
    .send(body);
  const events: LabEvent[] =
    res.status === 200
      ? res.text
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line) as LabEvent)
      : [];
  return { res, events };
}

describe('POST /api/lab/runs', () => {
  it('streams progress and a result with exactly one winner, for each of the 4 strategies', async () => {
    const { res, events } = await run({ slotId: day.slots[0], strategy: 'all', requests: 40 });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/application\/x-ndjson/);
    expect(events.at(-1)).toEqual({ type: 'done' });
    expect(events.some((e) => e.type === 'progress')).toBe(true);
    const results = events.flatMap((e) => (e.type === 'result' ? [e.result] : []));
    expect(results.map((r) => r.strategy)).toEqual([
      'pessimistic',
      'optimistic',
      'constraint',
      'serializable',
    ]);
    for (const r of results) {
      expect(r.counts.success).toBe(1);
      expect(r.counts.success + r.counts.unavailable + r.counts.conflict + r.counts.error).toBe(40);
      expect(r.counts.error).toBe(0);
      expect(r.activeHoldsAfter).toBe(1);
      expect(r.doubleBookings).toBe(0);
      expect(r.throughputRps).toBeGreaterThan(0);
    }
  });

  it('leaves the slot free afterwards', async () => {
    await run({ slotId: day.slots[0], strategy: 'optimistic', requests: 10 });
    const { rows } = await sql<{ n: number }>`
      SELECT count(*)::int AS n FROM slot_holds
      WHERE slot_id = ${day.slots[0]} AND released_at IS NULL
    `.execute(ctx.db);
    expect(rows[0]!.n).toBe(0);
    // A real patient can book it.
    await http.book(day.patients[0]!.cookie, day.slots[0]!);
  });

  it('refuses a slot that is already taken', async () => {
    await http.book(day.patients[0]!.cookie, day.slots[0]!);
    const { res } = await run({ slotId: day.slots[0], strategy: 'optimistic', requests: 10 });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('SLOT_NOT_FREE');
  });

  it('validates input and needs a login', async () => {
    expect((await run({ slotId: day.slots[0], strategy: 'magic', requests: 10 })).res.status).toBe(
      400,
    );
    expect(
      (await run({ slotId: day.slots[0], strategy: 'optimistic', requests: 501 })).res.status,
    ).toBe(400);
    const anon = await request(ctx.app)
      .post('/api/lab/runs')
      .send({ slotId: day.slots[0], strategy: 'optimistic', requests: 10 });
    expect(anon.status).toBe(401);
  });

  it('uses load-test accounts that cannot log in', async () => {
    await run({ slotId: day.slots[0], strategy: 'optimistic', requests: 5 });
    const res = await request(ctx.app)
      .post('/api/auth/login')
      .send({ email: 'loadtest.lab.1@example.com', password: 'x' });
    expect(res.status).toBe(401);
  });

  it('allows one run per slot across API processes (Postgres advisory lock)', async () => {
    // Another API process holding the lock = another connection holding it.
    const key = sql`hashtextextended(${'lab:' + day.slots[0]}, 0)`;
    await ctx.db.connection().execute(async (other) => {
      await sql`SELECT pg_advisory_lock(${key})`.execute(other);
      try {
        const { res } = await run({ slotId: day.slots[0], strategy: 'optimistic', requests: 5 });
        expect(res.status).toBe(409);
        expect(res.body.error.code).toBe('LAB_BUSY');
      } finally {
        await sql`SELECT pg_advisory_unlock(${key})`.execute(other);
      }
    });
    // Released: the next run goes ahead.
    expect(
      (await run({ slotId: day.slots[0], strategy: 'optimistic', requests: 5 })).res.status,
    ).toBe(200);
  });
});
