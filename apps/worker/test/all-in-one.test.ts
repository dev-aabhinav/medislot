import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { redisUrl, workerTestDatabaseUrl } from './helpers/env.ts';

// The free-hosting entry point (all-in-one.ts): the API and ONE worker in one
// container. Started as a real process, then stopped with SIGTERM like Render does.

const entry = fileURLToPath(new URL('../src/all-in-one.ts', import.meta.url));

async function runAllInOne(webConcurrency: number, port: number) {
  // Own Redis database so its queues never meet other tests' queues.
  const redis = new URL(redisUrl());
  redis.pathname = '/5';
  const child = spawn(process.execPath, [entry], {
    env: {
      ...process.env,
      NODE_ENV: 'test',
      DATABASE_URL: workerTestDatabaseUrl(),
      REDIS_URL: redis.toString(),
      API_PORT: String(port),
      WEB_CONCURRENCY: String(webConcurrency),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (d: Buffer) => (output += d.toString()));
  child.stderr.on('data', (d: Buffer) => (output += d.toString()));
  const exited = new Promise<number | null>((r) => child.on('exit', (code) => r(code)));
  const count = (text: string) => output.split(text).length - 1;

  // Ready when every API process listens and the worker has started.
  const deadline = Date.now() + 15_000;
  while (count('listening') < webConcurrency || count('worker started') < 1) {
    if (Date.now() > deadline) throw new Error(`did not start:\n${output}`);
    await new Promise((r) => setTimeout(r, 100));
  }
  const ready = await fetch(`http://localhost:${port}/api/health/ready`);
  child.kill('SIGTERM');
  const code = await exited;
  return { readyStatus: ready.status, code, output, count };
}

describe('all-in-one entry (API + worker in one container)', () => {
  it('serves the API, runs one worker, and stops both cleanly on SIGTERM', async () => {
    const r = await runAllInOne(1, 4311);
    expect(r.readyStatus).toBe(200);
    expect(r.count('worker started')).toBe(1);
    // The worker finished (hook ran) before the API process exited.
    expect(r.count('Worker stopped')).toBe(1);
    expect(r.output.indexOf('Worker stopped')).toBeLessThan(r.output.indexOf('Shutdown complete'));
    expect(r.code).toBe(0);
  });

  it('with several API processes there is still exactly one worker', async () => {
    const r = await runAllInOne(2, 4312);
    expect(r.readyStatus).toBe(200);
    expect(r.count('listening')).toBe(2);
    expect(r.count('worker started')).toBe(1);
    expect(r.count('Worker stopped')).toBe(1);
    expect(r.code).toBe(0);
  });
});
