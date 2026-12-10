import { performance } from 'node:perf_hooks';
import { sql } from 'kysely';
import type { LabEvent, LabOutcome, LabStrategyResult, StrategyName } from '@medislot/shared';
import { strategies } from '../booking/strategies/index.ts';
import { freeSlotIfUnused, isClaimable, readSlot } from '../booking/strategies/common.ts';
import type { AvailabilityCache } from '../cache/availability-cache.ts';
import type { DB } from '../db/database.ts';
import { HttpError } from '../lib/errors.ts';

// Concurrency Lab: fire N simultaneous claims at one real slot through a
// strategy, then count holds/appointments in the database. Uses load-test
// accounts that can't log in, calls the strategies directly (no HTTP or rate
// limits in the numbers) and releases the holds afterwards.

const percentile = (sorted: number[], p: number) =>
  sorted.length
    ? sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!
    : 0;
const round2 = (n: number) => Math.round(n * 100) / 100;

// One run per slot at a time, across all API processes: advisory lock keyed
// on the slot. Postgres drops it if the connection dies.
const labLockKey = (slotId: string) => sql`hashtextextended(${'lab:' + slotId}, 0)`;

// Load-test patients, created once and reused. Their password hash 'x' is not
// a valid scrypt hash, so nobody can ever log in as them.
export async function ensureLabPatients(db: DB, n: number): Promise<string[]> {
  const existing = await sql<{ n: number }>`
    SELECT count(*)::int AS n FROM users WHERE email LIKE 'loadtest.lab.%@example.com'
  `.execute(db);
  if (existing.rows[0]!.n < n) {
    await sql`
      INSERT INTO users (email, password_hash, full_name, role)
      SELECT 'loadtest.lab.' || i || '@example.com', 'x', 'Load Test Patient ' || i, 'patient'
      FROM generate_series(1, ${n}) AS i
      ON CONFLICT (email) DO NOTHING
    `.execute(db);
  }
  const rows = await db
    .selectFrom('users')
    .select('id')
    .where('email', 'like', 'loadtest.lab.%@example.com')
    .orderBy('email')
    .limit(n)
    .execute();
  return rows.map((r) => r.id);
}

export async function runLab(
  deps: { db: DB; cache: AvailabilityCache; poolSize: number },
  input: { slotId: string; strategies: StrategyName[]; requests: number },
  emit: (event: LabEvent) => void,
): Promise<LabStrategyResult[]> {
  const { db } = deps;
  const slot = await readSlot(db, input.slotId);
  if (!slot) throw new HttpError(404, 'NOT_FOUND', 'Slot not found');
  if (!isClaimable(slot)) {
    throw new HttpError(409, 'SLOT_NOT_FREE', 'Pick a free future slot: this one is taken or past');
  }
  // A session-level advisory lock belongs to one connection, so we reserve
  // one connection for the whole run: lock and unlock must use the same one.
  return db.connection().execute(async (conn) => {
    const { rows } = await sql<{ locked: boolean }>`
      SELECT pg_try_advisory_lock(${labLockKey(input.slotId)}) AS locked
    `.execute(conn);
    if (!rows[0]!.locked) {
      throw new HttpError(409, 'LAB_BUSY', 'A lab run is already using this slot');
    }
    try {
      return await runLocked(deps, input, emit);
    } finally {
      await sql`SELECT pg_advisory_unlock(${labLockKey(input.slotId)})`.execute(conn);
    }
  });
}

async function runLocked(
  deps: { db: DB; cache: AvailabilityCache; poolSize: number },
  input: { slotId: string; strategies: StrategyName[]; requests: number },
  emit: (event: LabEvent) => void,
): Promise<LabStrategyResult[]> {
  const { db } = deps;
  try {
    const patients = await ensureLabPatients(db, input.requests);
    const results: LabStrategyResult[] = [];
    for (const name of input.strategies) {
      results.push(await storm(deps, name, input.slotId, patients, emit));
      // Leave the slot exactly as we found it before the next strategy runs.
      await cleanUp(deps, input.slotId, patients);
    }
    return results;
  } finally {
    // Even if a run fails half-way, don't leave holds behind.
    await cleanUp(deps, input.slotId, await ensureLabPatients(db, input.requests)).catch(() => {});
  }
}

async function storm(
  deps: { db: DB; poolSize: number },
  name: StrategyName,
  slotId: string,
  patients: string[],
  emit: (event: LabEvent) => void,
): Promise<LabStrategyResult> {
  emit({ type: 'start', strategy: name, requests: patients.length, poolSize: deps.poolSize });
  const counts: Record<LabOutcome, number> = { success: 0, unavailable: 0, conflict: 0, error: 0 };
  const latencies: number[] = [];
  let attempts = 0;
  let settled = 0;
  let lastEmit = 0;

  const t0 = performance.now();
  // Promise.all starts every claim before awaiting any: N requests "at once".
  // The pool lets `poolSize` of them into Postgres at a time; the rest wait
  // for a connection, and that wait is part of their measured latency.
  await Promise.all(
    patients.map(async (patientId) => {
      const start = performance.now();
      try {
        const r = await strategies[name].claimSlot(deps.db, { slotId, patientId });
        attempts += r.attempts;
        if (r.ok) counts.success++;
        else if (r.reason === 'conflict') counts.conflict++;
        else counts.unavailable++;
      } catch {
        counts.error++;
      } finally {
        latencies.push(performance.now() - start);
        settled++;
        // Live progress, at most every 50 ms so the stream stays small.
        const now = performance.now();
        if (now - lastEmit > 50 || settled === patients.length) {
          lastEmit = now;
          emit({ type: 'progress', strategy: name, settled, counts: { ...counts } });
        }
      }
    }),
  );
  const wallMs = performance.now() - t0;

  // The proof: ask the database how many patients hold or have booked the slot.
  const { rows } = await sql<{ holds: number; booked: number }>`
    SELECT
      (SELECT count(*)::int FROM slot_holds
        WHERE slot_id = ${slotId} AND released_at IS NULL AND expires_at > now()) AS holds,
      (SELECT count(*)::int FROM appointments WHERE slot_id = ${slotId} AND status = 'booked') AS booked
  `.execute(deps.db);
  const { holds, booked } = rows[0]!;
  const sorted = [...latencies].sort((a, b) => a - b);
  const result: LabStrategyResult = {
    strategy: name,
    requests: patients.length,
    counts,
    attempts,
    wallMs: round2(wallMs),
    throughputRps: round2(patients.length / (wallMs / 1000)),
    latencyMs: {
      p50: round2(percentile(sorted, 50)),
      p95: round2(percentile(sorted, 95)),
      p99: round2(percentile(sorted, 99)),
      max: round2(sorted[sorted.length - 1] ?? 0),
    },
    activeHoldsAfter: holds,
    bookedAfter: booked,
    doubleBookings: Math.max(0, holds + booked - 1),
  };
  emit({ type: 'result', result });
  return result;
}

// Release every hold the lab's patients have on this slot, and free the slot.
async function cleanUp(
  deps: { db: DB; cache: AvailabilityCache },
  slotId: string,
  patients: string[],
) {
  await deps.db.transaction().execute(async (trx) => {
    await sql`
      UPDATE slot_holds SET released_at = now()
      WHERE slot_id = ${slotId} AND released_at IS NULL AND patient_id = ANY(${patients}::uuid[])
    `.execute(trx);
    await freeSlotIfUnused(trx, slotId);
  });
  await deps.cache.invalidateSlots(deps.db, [slotId]);
}
