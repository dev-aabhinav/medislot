import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { createMemoryEmailSender } from '@medislot/api/jobs';
import { bookedAppointment, sentCount } from './helpers/appointment.ts';
import { redisUrl, workerTestDatabaseUrl } from './helpers/env.ts';
import { createHarness } from './helpers/harness.ts';

// A worker process is killed (SIGKILL) in the middle of a job. Another worker
// must notice the job has stalled, run it again, and the reminder must still
// be sent exactly once.

const h = createHarness();
afterAll(() => h.close());

describe('worker crash', () => {
  it('a job from a killed worker is picked up by another worker and finished once', async () => {
    const appointmentId = await bookedAppointment(h.db);
    const job = await h.queues.notifications.add('appointment-reminder', {
      appointmentId,
      kind: 'reminder_1h',
    });

    // 1. Start the doomed worker in its own process and wait until it is
    //    in the middle of sending.
    const child = spawn(
      process.execPath,
      [fileURLToPath(new URL('./fixtures/crashing-worker.ts', import.meta.url))],
      {
        env: {
          ...process.env,
          DB_URL: workerTestDatabaseUrl(),
          REDIS_URL: redisUrl(),
          PREFIX: h.prefix,
        },
        stdio: ['ignore', 'pipe', 'inherit'],
      },
    );
    await new Promise<void>((resolve, reject) => {
      child.stdout.on('data', (d: Buffer) => d.toString().includes('STARTED') && resolve());
      child.on('exit', (code) => reject(new Error(`child exited early (${code})`)));
    });
    expect(await job.getState()).toBe('active');

    // 2. Pull the plug.
    child.removeAllListeners('exit');
    child.kill('SIGKILL');
    await new Promise((r) => child.once('exit', r));

    // 3. A healthy worker. Its stalled-job check finds the dead worker's job
    //    (lock not renewed for > lockDuration) and puts it back in the queue.
    const email = createMemoryEmailSender();
    let stalled = 0;
    for (const w of h.startWorkers(email, { lockDuration: 1000, stalledInterval: 500 })) {
      w.on('stalled', () => stalled++);
    }

    expect(await h.settled(job)).toBe('completed');
    expect(email.sent).toHaveLength(1);
    expect(await sentCount(h.db, appointmentId)).toBe(1);
    const done = (await h.queues.notifications.getJob(job.id!))!;
    expect(done.returnvalue).toEqual({ status: 'sent', channels: ['email'] });
    expect(stalled + (done.stalledCounter ?? 0)).toBeGreaterThan(0);
  });
});
