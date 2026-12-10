import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { useTestContext } from './helpers/context.ts';
import { createPatient } from './helpers/fixtures.ts';
import { redisUrl, testDatabaseUrl } from './helpers/urls.ts';

// The nightly demo reset (scripts/demo-reset.ts), run as a real process.

const script = fileURLToPath(new URL('../src/scripts/demo-reset.ts', import.meta.url));
const run = (env: Record<string, string>) =>
  spawnSync(process.execPath, [script], {
    env: { PATH: process.env.PATH, DATABASE_URL: testDatabaseUrl(), REDIS_URL: redisUrl(), ...env },
    encoding: 'utf8',
  });

describe('demo reset', () => {
  const ctx = useTestContext();

  it('refuses without the confirmation phrase and changes nothing', async () => {
    const visitor = await createPatient(ctx.db);
    const r = run({});
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/DEMO_RESET_CONFIRM/);
    const still = await ctx.db
      .selectFrom('users')
      .select('id')
      .where('id', '=', visitor.id)
      .executeTakeFirst();
    expect(still).toBeDefined();
  });

  it('wipes what visitors created and reloads only the fake demo data', async () => {
    const visitor = await createPatient(ctx.db);
    const r = run({ DEMO_RESET_CONFIRM: 'reset-demo-data' });
    expect(r.status, r.stderr).toBe(0);
    const gone = await ctx.db
      .selectFrom('users')
      .select('id')
      .where('id', '=', visitor.id)
      .executeTakeFirst();
    expect(gone).toBeUndefined();
    const emails = await ctx.db.selectFrom('users').select('email').execute();
    expect(emails.length).toBeGreaterThan(0);
    // Every account the demo ships with is a fake @example.com address.
    expect(emails.every((u) => u.email.endsWith('@example.com'))).toBe(true);
  });
});
