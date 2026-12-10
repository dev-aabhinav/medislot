import { describe, expect, it } from 'vitest';
import { createJobProducer, scheduleReminders } from '../src/jobs/producer.ts';
import type { Queues } from '../src/jobs/producer.ts';

// Unit tests with fake queues: which jobs get queued, with which ids and
// delays, and that a Redis outage never breaks the caller.

type Added = {
  queue: string;
  name: string;
  data: unknown;
  opts: { jobId?: string; delay?: number };
};

function fakeQueues(fail = false) {
  const added: Added[] = [];
  const queue = (name: string) => ({
    add: async (jobName: string, data: unknown, opts: Added['opts'] = {}) => {
      if (fail) throw new Error('connect ECONNREFUSED 127.0.0.1:6379');
      added.push({ queue: name, name: jobName, data, opts });
    },
    close: async () => {},
  });
  const queues = Object.fromEntries(
    ['system', 'holds', 'notifications', 'waitlist', 'maintenance'].map((n) => [n, queue(n)]),
  ) as unknown as Queues;
  return { queues, added };
}

const HOUR = 3600_000;

describe('scheduleReminders', () => {
  it('queues both reminders at the right times, with stable ids', async () => {
    const { queues, added } = fakeQueues();
    const now = Date.parse('2030-01-01T00:00:00Z');
    const startsAt = new Date(now + 48 * HOUR);
    expect(await scheduleReminders(queues, 'appt-1', startsAt, now)).toEqual([
      'reminder_24h',
      'reminder_1h',
    ]);
    expect(added.map((a) => [a.opts.jobId, a.opts.delay])).toEqual([
      ['reminder_24h-appt-1', 24 * HOUR],
      ['reminder_1h-appt-1', 47 * HOUR],
    ]);
  });

  it('skips a reminder whose time has already passed', async () => {
    const { queues, added } = fakeQueues();
    const now = Date.now();
    // Booked 3 hours ahead: "in 24 hours" would be wrong, the 1-hour one still fits.
    expect(await scheduleReminders(queues, 'appt-2', new Date(now + 3 * HOUR), now)).toEqual([
      'reminder_1h',
    ]);
    // Booked 30 minutes ahead: no reminders at all.
    expect(await scheduleReminders(queues, 'appt-3', new Date(now + HOUR / 2), now)).toEqual([]);
    expect(added).toHaveLength(1);
  });
});

describe('createJobProducer', () => {
  it('queues the hold expiry for when the hold expires', async () => {
    const { queues, added } = fakeQueues();
    const producer = createJobProducer(queues);
    const expiresAt = new Date(Date.now() + 5 * 60_000);
    await producer.holdCreated({ holdId: 'h1', expiresAt });
    expect(added[0]).toMatchObject({ queue: 'holds', name: 'expire-hold', data: { holdId: 'h1' } });
    expect(added[0]!.opts.jobId).toBe('expire-hold-h1');
    // ~5 minutes + 1 second of margin.
    expect(added[0]!.opts.delay).toBeGreaterThan(5 * 60_000 - 1000);
    expect(added[0]!.opts.delay).toBeLessThanOrEqual(5 * 60_000 + 1000);
  });

  it('an offer queues both the notification and its expiry', async () => {
    const { queues, added } = fakeQueues();
    await createJobProducer(queues).offerCreated({ entryId: 'e1', expiresAt: new Date() });
    expect(added.map((a) => `${a.queue}/${a.name}`).sort()).toEqual([
      'notifications/waitlist-offer',
      'waitlist/expire-offer',
    ]);
  });

  it('never throws when Redis is down: it logs and the request carries on', async () => {
    const { queues } = fakeQueues(true);
    const logs: string[] = [];
    const producer = createJobProducer(queues, { log: (m) => logs.push(m) });
    await expect(producer.slotFreed('s1')).resolves.toBeUndefined();
    expect(logs[0]).toMatch(/could not queue waitlist promote: connect ECONNREFUSED/);
  });

  it('gives up after the timeout instead of hanging the request', async () => {
    const queues = {
      waitlist: { add: () => new Promise(() => {}) },
    } as unknown as Queues;
    const logs: string[] = [];
    const producer = createJobProducer(queues, { timeoutMs: 50, log: (m) => logs.push(m) });
    await producer.slotFreed('s1');
    expect(logs[0]).toMatch(/Timed out after 50ms/);
  });
});
