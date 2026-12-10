import { afterAll, describe, expect, it } from 'vitest';
import { createHarness } from './helpers/harness.ts';

// A job really travels: queue (Redis) → worker → result stored back.
const h = createHarness();
h.startWorkers();
afterAll(() => h.close());

describe('worker pipeline', () => {
  it('processes a ping job and returns pong', async () => {
    const job = await h.queues.system.add('ping', {});
    expect(await h.settled(job)).toBe('completed');
    expect((await h.queues.system.getJob(job.id!))?.returnvalue).toBe('pong');
  });

  it('sends an unknown job straight to the failed list, without 5 retries', async () => {
    const job = await h.queues.system.add('mystery', {});
    expect(await h.settled(job)).toBe('failed');
    const failed = (await h.queues.system.getJob(job.id!))!;
    expect(failed.failedReason).toMatch(/Unknown system job/);
    // UnrecoverableError: attempt 1 of 5 was the last.
    expect(failed.attemptsMade).toBe(1);
  });

  it('registers the recurring schedules once, however many workers start', async () => {
    const { registerSchedules } = await import('../src/schedules.ts');
    await registerSchedules(h.queues, 'Asia/Kolkata');
    await registerSchedules(h.queues, 'Asia/Kolkata'); // a second worker starting
    const schedulers = await h.queues.maintenance.getJobSchedulers();
    expect(schedulers.map((s) => s.key).sort()).toEqual([
      'generate-slots',
      'purge-idempotency-keys',
      'schedule-reminders',
      'sweep-expired',
    ]);
    const daily = schedulers.find((s) => s.key === 'generate-slots')!;
    expect(daily).toMatchObject({ pattern: '30 0 * * *', tz: 'Asia/Kolkata' });
  });
});
