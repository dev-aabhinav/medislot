import { sql } from 'kysely';
import { afterAll, describe, expect, it } from 'vitest';
import { STRATEGIES } from '@medislot/shared';
import { createDatabase } from '../src/db/database.ts';
import { strategies } from '../src/booking/strategies/index.ts';
import { createDbPool } from '../src/lib/dependencies.ts';
import { useTestContext } from './helpers/context.ts';
import { createDoctor, createPatient } from './helpers/fixtures.ts';
import { testDatabaseUrl } from './helpers/urls.ts';

// The same correctness tests run against all four strategies.
// Contention tests use their own pool of 20 connections so requests truly
// overlap inside Postgres instead of queueing in the app.

const ctx = useTestContext();
const contentionDb = createDatabase(createDbPool(testDatabaseUrl(), 20));
afterAll(() => contentionDb.destroy());

async function setup(patients = 1) {
  const { doctorId } = await createDoctor(ctx.db);
  const slot = await ctx.db
    .insertInto('slots')
    .values({
      doctor_id: doctorId,
      starts_at: '2030-01-07T03:30:00Z',
      ends_at: '2030-01-07T03:45:00Z',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const patientIds: string[] = [];
  for (let i = 0; i < patients; i++) patientIds.push((await createPatient(ctx.db)).id);
  return { doctorId, slotId: slot.id, patientIds };
}

async function activeHolds(slotId: string): Promise<number> {
  const { rows } = await sql<{ n: string }>`
    SELECT count(*) AS n FROM slot_holds WHERE slot_id = ${slotId} AND released_at IS NULL
  `.execute(ctx.db);
  return Number(rows[0]!.n);
}

describe.each(STRATEGIES)('%s strategy', (name) => {
  const strategy = strategies[name];

  it('30 patients claiming one slot at once: exactly one wins', async () => {
    const { slotId, patientIds } = await setup(30);
    const results = await Promise.all(
      patientIds.map((patientId) => strategy.claimSlot(contentionDb, { slotId, patientId })),
    );
    const winners = results.filter((r) => r.ok);
    expect(winners).toHaveLength(1);
    // Every loser was told "no" cleanly, none crashed.
    for (const r of results.filter((x) => !x.ok)) {
      expect(['unavailable', 'conflict']).toContain(r.ok ? '' : r.reason);
    }
    expect(await activeHolds(slotId)).toBe(1);
    const slot = await ctx.db
      .selectFrom('slots')
      .select('status')
      .where('id', '=', slotId)
      .executeTakeFirstOrThrow();
    expect(slot.status).toBe('held');
  });

  it('refuses a slot that is already held', async () => {
    const { slotId, patientIds } = await setup(2);
    expect((await strategy.claimSlot(ctx.db, { slotId, patientId: patientIds[0]! })).ok).toBe(true);
    const second = await strategy.claimSlot(ctx.db, { slotId, patientId: patientIds[1]! });
    expect(second.ok).toBe(false);
    // The constraint strategy doesn't look first; it learns from the unique
    // violation, so it reports 'conflict'. The others see the hold and say 'unavailable'.
    expect(second.ok ? '' : second.reason).toBe(name === 'constraint' ? 'conflict' : 'unavailable');
  });

  it('takes over a slot whose previous hold has expired', async () => {
    const { slotId, patientIds } = await setup(2);
    await ctx.db
      .insertInto('slot_holds')
      .values({
        slot_id: slotId,
        patient_id: patientIds[0]!,
        expires_at: new Date(Date.now() - 1000),
      })
      .execute();
    await ctx.db.updateTable('slots').set({ status: 'held' }).where('id', '=', slotId).execute();

    const result = await strategy.claimSlot(ctx.db, { slotId, patientId: patientIds[1]! });
    expect(result.ok).toBe(true);
    expect(await activeHolds(slotId)).toBe(1); // old one released, new one active
  });

  it('refuses a booked slot', async () => {
    const { doctorId, slotId, patientIds } = await setup(2);
    await ctx.db
      .insertInto('appointments')
      .values({ slot_id: slotId, patient_id: patientIds[0]!, doctor_id: doctorId })
      .execute();
    await ctx.db.updateTable('slots').set({ status: 'booked' }).where('id', '=', slotId).execute();
    const result = await strategy.claimSlot(ctx.db, { slotId, patientId: patientIds[1]! });
    expect(result.ok).toBe(false);
  });

  it('reports not_found for an unknown slot', async () => {
    const { patientIds } = await setup(1);
    const result = await strategy.claimSlot(ctx.db, {
      slotId: '00000000-0000-4000-8000-000000000000',
      patientId: patientIds[0]!,
    });
    expect(result).toMatchObject({ ok: false, reason: 'not_found' });
  });

  it('rolls back completely if any step fails', async () => {
    const { slotId } = await setup(0);
    // A patient id that doesn't exist makes the hold INSERT fail (foreign key)
    // after the slot row may already have been updated.
    await expect(
      strategy.claimSlot(ctx.db, { slotId, patientId: '00000000-0000-4000-8000-000000000000' }),
    ).rejects.toMatchObject({ code: '23503' });
    const slot = await ctx.db
      .selectFrom('slots')
      .select(['status', 'version'])
      .where('id', '=', slotId)
      .executeTakeFirstOrThrow();
    expect(slot).toEqual({ status: 'available', version: 0 }); // untouched
    expect(await activeHolds(slotId)).toBe(0);
  });
});
