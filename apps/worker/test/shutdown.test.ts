import { afterAll, describe, expect, it } from 'vitest';
import { bookedAppointment, sentCount } from './helpers/appointment.ts';
import { createHarness } from './helpers/harness.ts';

// Graceful shutdown: worker.close() (what SIGTERM triggers in main.ts) waits
// for the job in progress to finish instead of cutting it off.

const h = createHarness();
afterAll(() => h.close());

describe('graceful shutdown', () => {
  it('finishes the job in progress before the worker stops', async () => {
    let sendStarted!: () => void;
    const started = new Promise<void>((r) => (sendStarted = r));
    const sent: string[] = [];
    const slowEmail = {
      name: 'slow',
      async send(m: { to: string }) {
        sendStarted();
        await new Promise((r) => setTimeout(r, 800)); // a slow provider
        sent.push(m.to);
      },
    };
    const workers = h.startWorkers(slowEmail);
    const appointmentId = await bookedAppointment(h.db);
    const job = await h.queues.notifications.add('appointment-reminder', {
      appointmentId,
      kind: 'reminder_24h',
    });
    await started;

    // Shut down while the email is still being sent.
    await Promise.all(workers.map((w) => w.close()));

    // close() returned only after the job completed.
    expect(sent).toHaveLength(1);
    expect(await job.getState()).toBe('completed');
    expect(await sentCount(h.db, appointmentId)).toBe(1);
  });
});
