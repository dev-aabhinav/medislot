import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { Redis } from 'ioredis';
import { sql } from 'kysely';
import pg from 'pg';
import { strategies } from '../booking/strategies/index.ts';
import { createAvailabilityCache } from '../cache/availability-cache.ts';
import { createDatabase } from '../db/database.ts';
import { migrate, MIGRATIONS_DIR } from '../db/migrate.ts';
import { seed } from '../db/seed.ts';

// Availability cache benchmark: the same HTTP read load against the real API
// server, with the cache OFF (every read hits Postgres) and ON.
//
//   npm run bench:availability -- --seconds 10 --concurrency 32 --rounds 3 --writes 20
//
// - The API runs as a separate child process (node src/server.ts), so the
//   load generator doesn't share its event loop.
// - Separate `<db>_bench` database, seeded with the fake demo data. The
//   requests are LOAD-TEST TRAFFIC from this script, not real users.
// - Load: `concurrency` clients in a loop, each GET /api/doctors/:id/availability
//   for a random (doctor, day) among 8 doctors x 7 days (56 distinct keys).
// - "read-only": reads only. "mixed": while reading, `writes` holds per second
//   are placed directly in the DB and the cache is invalidated exactly as the
//   API does, so the hit rate reflects real invalidation churn.
// - Every run starts with a cold cache and no holds. Warm-up 3s not recorded.
//   Cache off/on are interleaved per round. Raw numbers go to bench/results/.

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}
const seconds = Number(arg('seconds', '10'));
const concurrency = Number(arg('concurrency', '32'));
const rounds = Number(arg('rounds', '3'));
const writesPerSecond = Number(arg('writes', '20'));
const port = Number(arg('port', '4100'));

const baseUrl = process.env.DATABASE_URL ?? 'postgres://medislot:medislot@localhost:5432/medislot';
const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379';
const benchUrl = new URL(baseUrl);
benchUrl.pathname = `${benchUrl.pathname.slice(1)}_bench`;
const apiDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const percentile = (sorted: number[], p: number) =>
  sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
const round2 = (n: number) => Math.round(n * 100) / 100;
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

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

async function startServer(cache: 'on' | 'off'): Promise<ChildProcess> {
  const child = spawn(process.execPath, ['src/server.ts'], {
    cwd: apiDir,
    env: {
      ...process.env,
      NODE_ENV: 'development',
      API_PORT: String(port),
      DATABASE_URL: benchUrl.toString(),
      REDIS_URL: redisUrl,
      AVAILABILITY_CACHE: cache,
    },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  for (let i = 0; i < 100; i++) {
    try {
      const res = await fetch(`http://localhost:${port}/api/health/ready`);
      if (res.ok) return child;
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  child.kill('SIGKILL');
  throw new Error('API did not start');
}

async function stopServer(child: ChildProcess) {
  child.kill('SIGTERM');
  await new Promise((r) => child.once('exit', r));
}

async function main() {
  await ensureDatabase();
  const db = createDatabase(
    new pg.Pool({ connectionString: benchUrl.toString(), max: 5, options: '-c timezone=UTC' }),
  );
  const seeded = await seed(db, { horizonDays: 14 });
  const redis = new Redis(redisUrl, { maxRetriesPerRequest: 1 });
  // Same keys as the API's cache: lets this script wipe it (cold start) and
  // invalidate after its writes exactly like the API would.
  const cache = createAvailabilityCache(redis);

  const doctors = await db.selectFrom('doctors').select('id').orderBy('id').execute();
  const patients = await db
    .selectFrom('users')
    .select('id')
    .where('role', '=', 'patient')
    .execute();
  const days = Array.from({ length: 7 }, (_, i) =>
    new Date(Date.now() + (i + 1) * 86_400_000).toLocaleDateString('en-CA', {
      timeZone: 'Asia/Kolkata',
    }),
  );
  const keys = doctors.flatMap((d) => days.map((day) => ({ doctorId: d.id, day })));
  const futureSlots = (
    await db
      .selectFrom('slots')
      .select('id')
      .where('starts_at', '>', new Date(Date.now() + 86_400_000))
      .execute()
  ).map((s) => s.id);

  async function resetState() {
    await sql`UPDATE slot_holds SET released_at = now() WHERE released_at IS NULL`.execute(db);
    await sql`UPDATE slots SET status = 'available' WHERE status = 'held'`.execute(db);
    await cache.invalidateAll(); // cold cache for every run
  }

  // One measured period of load. Returns raw latencies and outcome counts.
  async function load(durationMs: number, withWrites: boolean) {
    const latencies: number[] = [];
    let hits = 0;
    let misses = 0;
    let errors = 0;
    let writes = 0;
    const end = performance.now() + durationMs;
    let rng = 42; // deterministic pseudo-random sequence, same for every run
    const next = () => (rng = (rng * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;

    const client = async () => {
      while (performance.now() < end) {
        const k = keys[Math.floor(next() * keys.length)]!;
        const t = performance.now();
        try {
          const res = await fetch(
            `http://localhost:${port}/api/doctors/${k.doctorId}/availability?date=${k.day}`,
          );
          await res.arrayBuffer();
          if (!res.ok) errors++;
          else if (res.headers.get('x-cache') === 'HIT') hits++;
          else misses++;
        } catch {
          errors++;
        }
        latencies.push(performance.now() - t);
      }
    };
    const writer = async () => {
      if (!withWrites || writesPerSecond <= 0) return;
      const every = 1000 / writesPerSecond;
      while (performance.now() < end) {
        const slotId = futureSlots[Math.floor(Math.random() * futureSlots.length)]!;
        const patientId = patients[writes % patients.length]!.id;
        const r = await strategies.optimistic.claimSlot(db, { slotId, patientId });
        if (r.ok) {
          await cache.invalidateSlots(db, [slotId]);
          writes++;
        }
        await new Promise((res) => setTimeout(res, every));
      }
    };
    const t0 = performance.now();
    await Promise.all([...Array.from({ length: concurrency }, client), writer()]);
    const wallMs = performance.now() - t0;
    return { latencies, hits, misses, errors, writes, wallMs };
  }

  type Run = {
    scenario: string;
    cache: 'on' | 'off';
    round: number;
    requests: number;
    throughputRps: number;
    latencyMs: { p50: number; p95: number; p99: number; max: number; mean: number };
    hits: number;
    misses: number;
    hitRate: number | null;
    errors: number;
    writes: number;
  };
  const runs: Run[] = [];

  for (const scenario of ['read-only', 'mixed'] as const) {
    for (let round = 1; round <= rounds; round++) {
      for (const mode of ['off', 'on'] as const) {
        await resetState();
        const server = await startServer(mode);
        try {
          await load(3000, scenario === 'mixed'); // warm-up, not recorded
          await resetState();
          const r = await load(seconds * 1000, scenario === 'mixed');
          const sorted = [...r.latencies].sort((a, b) => a - b);
          const run: Run = {
            scenario,
            cache: mode,
            round,
            requests: sorted.length,
            throughputRps: round2(sorted.length / (r.wallMs / 1000)),
            latencyMs: {
              p50: round2(percentile(sorted, 50)),
              p95: round2(percentile(sorted, 95)),
              p99: round2(percentile(sorted, 99)),
              max: round2(sorted[sorted.length - 1]!),
              mean: round2(sorted.reduce((a, b) => a + b, 0) / sorted.length),
            },
            hits: r.hits,
            misses: r.misses,
            hitRate:
              r.hits + r.misses ? Math.round((r.hits / (r.hits + r.misses)) * 10000) / 10000 : null,
            errors: r.errors,
            writes: r.writes,
          };
          runs.push(run);
          console.log(
            `${scenario.padEnd(9)} cache=${mode} round ${round}: ${run.throughputRps} req/s, ` +
              `p50 ${run.latencyMs.p50} ms, p95 ${run.latencyMs.p95} ms, p99 ${run.latencyMs.p99} ms, ` +
              `hit rate ${run.hitRate ?? '-'}, errors ${run.errors}, writes ${run.writes}`,
          );
        } finally {
          await stopServer(server);
        }
      }
    }
  }

  const summary = (['read-only', 'mixed'] as const).flatMap((scenario) =>
    (['off', 'on'] as const).map((mode) => {
      const rs = runs.filter((r) => r.scenario === scenario && r.cache === mode);
      return {
        scenario,
        cache: mode,
        medianThroughputRps: median(rs.map((r) => r.throughputRps)),
        medianP50Ms: median(rs.map((r) => r.latencyMs.p50)),
        medianP95Ms: median(rs.map((r) => r.latencyMs.p95)),
        medianP99Ms: median(rs.map((r) => r.latencyMs.p99)),
        medianHitRate: mode === 'on' ? median(rs.map((r) => r.hitRate ?? 0)) : null,
        totalErrors: rs.reduce((n, r) => n + r.errors, 0),
      };
    }),
  );
  console.table(summary);

  const pgVersion = (await sql<{ v: string }>`SELECT version() AS v`.execute(db)).rows[0]!.v;
  const date = new Date().toISOString().slice(0, 10);
  const record = {
    benchmark: 'availability-cache',
    date: new Date().toISOString(),
    command: `npm run bench:availability -- ${process.argv.slice(2).join(' ')}`.trim(),
    trafficLabel: 'load-test traffic generated by this script (no real users)',
    machine: {
      cpus: os.cpus().length,
      cpuModel: os.cpus()[0]?.model,
      totalMemGiB: round2(os.totalmem() / 2 ** 30),
      platform: `${os.platform()} ${os.release()}`,
      node: process.version,
      postgres: pgVersion,
      note: 'API server (child process), load generator, Postgres and Redis (Docker) all on the same machine.',
    },
    config: {
      seconds,
      warmupSeconds: 3,
      concurrency,
      rounds,
      writesPerSecondInMixed: writesPerSecond,
      distinctKeys: keys.length,
      cacheTtlSeconds: 30,
      apiDbPool: 10,
      seeded,
    },
    summary,
    runs,
  };
  const outDir = path.resolve(apiDir, '../../bench/results');
  await mkdir(outDir, { recursive: true });
  const file = path.join(outDir, `${date}-availability-cache.json`);
  await writeFile(file, `${JSON.stringify(record, null, 2)}\n`);
  console.log(`Wrote ${path.relative(process.cwd(), file)}`);

  await redis.quit();
  await db.destroy();
}

await main();
