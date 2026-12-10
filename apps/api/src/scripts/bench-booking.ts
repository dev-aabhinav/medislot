import { writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import pg from 'pg';
import { sql } from 'kysely';
import { STRATEGIES } from '@medislot/shared';
import type { StrategyName } from '@medislot/shared';
import { createDatabase } from '../db/database.ts';
import { migrate, MIGRATIONS_DIR } from '../db/migrate.ts';
import { strategies } from '../booking/strategies/index.ts';
import type { ClaimResult } from '../booking/strategies/index.ts';

// Booking-storm benchmark: N simulated patients try to hold the SAME slot at
// the same moment, for each of the four strategies.
//
//   npm run bench:booking -- --requests 100,500 --rounds 5 --pool 20
//
// - Runs against a separate `<db>_bench` database (created and migrated here),
//   never your dev data.
// - All simulated patients are labelled load-test users (loadtest.N@example.com).
// - Calls the strategy functions directly (DB level, no HTTP), so it measures
//   the locking strategies themselves. HTTP-level load tests come in M7 (k6).
// - Strategies are interleaved round by round so background noise affects all
//   of them roughly equally.
// - Writes raw JSON to bench/results/. Nothing is summarised by hand.

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}

const requestCounts = arg('requests', '100,500').split(',').map(Number);
const rounds = Number(arg('rounds', '5'));
const poolSize = Number(arg('pool', '20'));
const only = arg('strategies', STRATEGIES.join(',')).split(',') as StrategyName[];

const baseUrl = process.env.DATABASE_URL ?? 'postgres://medislot:medislot@localhost:5432/medislot';
const benchUrl = new URL(baseUrl);
benchUrl.pathname = `${benchUrl.pathname.slice(1)}_bench`;

const percentile = (sorted: number[], p: number) =>
  sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
const round2 = (n: number) => Math.round(n * 100) / 100;

async function ensureDatabase() {
  const admin = new pg.Client({ connectionString: baseUrl });
  await admin.connect();
  const name = benchUrl.pathname.slice(1);
  const { rowCount } = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
  if (!rowCount) await admin.query(`CREATE DATABASE "${name.replaceAll('"', '')}"`);
  await admin.end();
  const pool = new pg.Pool({ connectionString: benchUrl.toString(), max: 1 });
  await migrate(pool, MIGRATIONS_DIR);
  await pool.end();
}

async function main() {
  await ensureDatabase();
  const db = createDatabase(
    new pg.Pool({
      connectionString: benchUrl.toString(),
      max: poolSize,
      options: '-c timezone=UTC',
    }),
  );

  // Fresh fixtures: one load-test clinic + doctor, and enough load-test patients.
  await sql`TRUNCATE users, clinics, idempotency_keys RESTART IDENTITY CASCADE`.execute(db);
  const clinic = await db
    .insertInto('clinics')
    .values({ name: 'Load Test Clinic', city: 'Bench', address: '-' })
    .returning('id')
    .executeTakeFirstOrThrow();
  const docUser = await db
    .insertInto('users')
    .values({
      email: 'loadtest.doctor@example.com',
      password_hash: 'x',
      full_name: 'Load Test Doctor',
      role: 'doctor',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const doctor = await db
    .insertInto('doctors')
    .values({
      user_id: docUser.id,
      clinic_id: clinic.id,
      specialty: 'Load Test',
      consultation_fee_paise: 0,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const maxN = Math.max(...requestCounts);
  const patients = await db
    .insertInto('users')
    .values(
      Array.from({ length: maxN }, (_, i) => ({
        email: `loadtest.${i}@example.com`,
        password_hash: 'x',
        full_name: `Load Test Patient ${i}`,
        role: 'patient' as const,
      })),
    )
    .returning('id')
    .execute();

  let slotMinute = 0;
  const runs: Awaited<ReturnType<typeof storm>>[] = [];

  // One storm: n patients, one fresh slot, one strategy.
  async function storm(name: StrategyName, n: number, r: number) {
    // A brand-new slot for every run, so every storm starts from the same state.
    const startsAt = new Date(Date.UTC(2031, 0, 1) + slotMinute++ * 15 * 60_000);
    const slot = await db
      .insertInto('slots')
      .values({
        doctor_id: doctor.id,
        starts_at: startsAt,
        ends_at: new Date(startsAt.getTime() + 15 * 60_000),
      })
      .returning('id')
      .executeTakeFirstOrThrow();

    const latencies: number[] = [];
    const outcomes = { success: 0, unavailable: 0, conflict: 0, notFound: 0, error: 0 };
    const errors: Record<string, number> = {};
    let attempts = 0;

    const t0 = performance.now();
    await Promise.all(
      patients.slice(0, n).map(async (p) => {
        const start = performance.now();
        try {
          const res: ClaimResult = await strategies[name].claimSlot(db, {
            slotId: slot.id,
            patientId: p.id,
          });
          attempts += res.attempts;
          if (res.ok) outcomes.success++;
          else if (res.reason === 'unavailable') outcomes.unavailable++;
          else if (res.reason === 'conflict') outcomes.conflict++;
          else outcomes.notFound++;
        } catch (err) {
          outcomes.error++;
          const code = (err as { code?: string }).code ?? (err as Error).message;
          errors[code] = (errors[code] ?? 0) + 1;
        } finally {
          latencies.push(performance.now() - start);
        }
      }),
    );
    const wallMs = performance.now() - t0;

    // Verify correctness from the database, not from our counters.
    const { rows } = await sql<{ n: string }>`
      SELECT count(*) AS n FROM slot_holds WHERE slot_id = ${slot.id} AND released_at IS NULL
    `.execute(db);
    const activeHolds = Number(rows[0]!.n);

    latencies.sort((a, b) => a - b);
    const run = {
      strategy: name,
      requests: n,
      round: r,
      wallMs: round2(wallMs),
      throughputPerSec: round2((n / wallMs) * 1000),
      latencyMs: {
        p50: round2(percentile(latencies, 50)),
        p95: round2(percentile(latencies, 95)),
        p99: round2(percentile(latencies, 99)),
        max: round2(latencies[latencies.length - 1]!),
      },
      ...outcomes,
      totalAttempts: attempts,
      errors,
      activeHoldsAfter: activeHolds,
      doubleBooking: activeHolds > 1,
    };
    return run;
  }

  // Warm-up (not recorded): first queries pay for connection setup and cold
  // caches, which would unfairly slow whichever strategy runs first.
  for (const name of only) await storm(name, Math.min(50, maxN), 0);
  console.log('--- warm-up done, recording ---');

  for (const n of requestCounts) {
    for (let r = 1; r <= rounds; r++) {
      for (const name of only) {
        const run = await storm(name, n, r);
        runs.push(run);
        console.log(
          `${name.padEnd(12)} n=${n} r=${r} wall=${run.wallMs}ms p50=${run.latencyMs.p50}ms ` +
            `p95=${run.latencyMs.p95}ms ok=${run.success} unavailable=${run.unavailable} ` +
            `conflict=${run.conflict} error=${run.error} attempts=${run.totalAttempts} ` +
            `activeHolds=${run.activeHoldsAfter}`,
        );
      }
    }
  }

  const pgVersion = (await sql<{ v: string }>`SELECT version() AS v`.execute(db)).rows[0]!.v;
  await db.destroy();

  const result = {
    date: new Date().toISOString(),
    command: `node src/scripts/bench-booking.ts ${process.argv.slice(2).join(' ')}`.trim(),
    machine: {
      cpus: os.cpus().length,
      cpuModel: os.cpus()[0]?.model,
      totalMemGiB: round2(os.totalmem() / 2 ** 30),
      platform: `${os.platform()} ${os.release()}`,
      node: process.version,
      postgres: pgVersion,
      note: 'Postgres in Docker on the same machine as the benchmark client (shared CPUs).',
    },
    config: {
      requestCounts,
      rounds,
      poolSize,
      strategies: only,
      holdMinutes: 5,
      level: 'database (no HTTP)',
    },
    runs,
  };
  const dir = path.resolve(import.meta.dirname, '../../../../bench/results');
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `${result.date.slice(0, 10)}-booking-strategies.json`);
  await writeFile(file, JSON.stringify(result, null, 2) + '\n');
  console.log(`\nRaw results written to ${path.relative(process.cwd(), file)}`);
}

await main();
