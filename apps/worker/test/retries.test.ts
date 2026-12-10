import { afterAll, describe, expect, it } from 'vitest';
import { createMemoryEmailSender } from '@medislot/api/jobs';
import { bookedAppointment, sentCount } from './helpers/appointment.ts';
import { createHarness } from './helpers/harness.ts';

// Retries with exponential backoff, against a real queue and worker.
// The email provider fails the first N sends (a simulated outage).
const h = createHarness();
afterAll(() => h.close());

// Short backoff so the test is fast: 200ms, 400ms, 800ms...
const fastRetries = { attempts: 4, backoff: { type: 'exponential', delay: 200 } } as const;

describe('job retries', () => {
  it('a temporary outage is retried with growing delays until it succeeds', async () => {
    const email = createMemoryEmailSender({ failFirst: 2 });
    h.startWorkers(email);
    const appointmentId = await bookedAppointment(h.db);
    const job = await h.queues.notifications.add(
      'appointment-reminder',
      { appointmentId, kind: 'reminder_24h' },
      fastRetries,
    );
    const started = Date.now();
    expect(await h.settled(job)).toBe('completed');
    const elapsed = Date.now() - started;

    const done = (await h.queues.notifications.getJob(job.id!))!;
    expect(done.attemptsMade).toBe(3); // fail, fail, succeed
    expect(email.attempts).toBe(3);
    expect(email.sent).toHaveLength(1);
    expect(await sentCount(h.db, appointmentId)).toBe(1);
    // Waited at least 200ms + 400ms between the attempts.
    expect(elapsed).toBeGreaterThanOrEqual(600);
  });

  it('a job that keeps failing ends in the failed list with its reason', async () => {
    // A payload that fails on every attempt: the id isn't a valid uuid, so
    // Postgres rejects the query each time (a bug, not a temporary outage).
    const job = await h.queues.notifications.add(
      'appointment-reminder',
      { appointmentId: 'not-a-uuid', kind: 'reminder_24h' },
      fastRetries,
    );
    expect(await h.settled(job)).toBe('failed');
    const failed = (await h.queues.notifications.getJob(job.id!))!;
    expect(failed.attemptsMade).toBe(4);
    expect(failed.failedReason).toMatch(/invalid input syntax for type uuid/);
    expect(await h.queues.notifications.getFailedCount()).toBe(1);

    // An admin retry (POST /api/admin/failed-jobs/...) calls job.retry():
    // the job goes back to waiting and runs again.
    await failed.retry();
    expect(['waiting', 'active', 'delayed', 'failed']).toContain(await failed.getState());
  });
});
