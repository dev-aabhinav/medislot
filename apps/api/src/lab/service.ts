import { performance } from 'node:perf_hooks';
import { sql } from 'kysely';
import type { LabEvent, LabOutcome, LabStrategyResult, StrategyName } from '@medislot/shared';
import { strategies } from '../booking/strategies/index.ts';
import { freeSlotIfUnused, isClaimable, readSlot } from '../booking/strategies/common.ts';
import type { AvailabilityCache } from '../cache/availability-cache.ts';
import type { DB } from '../db/database.ts';
import { HttpError } from '../lib/errors.ts';

// Concurrency Lab: the live demo of the core rule. Fires N simultaneous hold attempts at
// ONE real slot through the chosen strategy, the same code path the booking
// API uses, then checks the DATABASE to prove there is exactly one winner.
//
// Clinic analogy: N people rush the desk at the same instant asking for the
// same chair. The lab counts who got it, who was told "taken", and then
// opens the register to check only one name is written.
//
// Honesty rules (from the project brief):
//   - The simulated patients are load-test accounts (loadtest.lab.N@example.com)
//     that can't log in; every number shown is measured during this run.
//   - Afterwards the lab releases its holds, so the slot is bookable again.
//
// Calls the strategy functions directly (like bench:booking), so the HTTP
// layer, idempotency and rate limits are not part of the measurement.

const percentile = (sorted: number[], p: number) =>
  sorted.length
    ? sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!
    : 0;
const round2 = (n: number) => Math.round(n * 100) / 100;

// One lab run per slot at a time: two overlapping runs on the same slot
// would make each other's numbers meaningless. M7 runs the API as several
// processes (cluster mode), so an in-memory Set is not enough any more: we
// take a Postgres ADVISORY LOCK keyed on the slot. It's visible to every API
// process and server, and Postgres drops it by itself if our connection dies.
// (Advisory = Postgres doesn't attach it to any row; only code that asks for
// the same key is affected.)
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

  // The proof: ask the DATABASE how many patients hold or have booked the slot.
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
