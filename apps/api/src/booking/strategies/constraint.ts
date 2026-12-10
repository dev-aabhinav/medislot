import { sql } from 'kysely';
import type { BookingStrategy } from './types.ts';
import { markSlotHeld, PG, pgCode, releaseExpiredHolds } from './common.ts';
import { HOLD_MINUTES } from '@medislot/shared';

// Strategy 3: no lock, no version check. Insert the hold and let the partial
// unique index (one unreleased hold per slot) reject the loser with 23505.
// The INSERT ... SELECT ... WHERE also skips past or booked slots.

export const constraint: BookingStrategy = {
  name: 'constraint',
  async claimSlot(db, { slotId, patientId }) {
    try {
      return await db.transaction().execute(async (trx) => {
        await releaseExpiredHolds(trx, slotId);

        const { rows } = await sql<{ id: string; expiresAt: Date }>`
          INSERT INTO slot_holds (slot_id, patient_id, expires_at)
          SELECT s.id, ${patientId}, now() + make_interval(mins => ${HOLD_MINUTES})
          FROM slots s
          WHERE s.id = ${slotId}
            AND s.starts_at > now()
            AND s.status IN ('available', 'held')
            AND NOT EXISTS (SELECT 1 FROM appointments a
                            WHERE a.slot_id = s.id AND a.status = 'booked')
          RETURNING id, expires_at AS "expiresAt"
        `.execute(trx);
        const hold = rows[0];
        if (!hold) {
          const exists = await trx
            .selectFrom('slots')
            .select('id')
            .where('id', '=', slotId)
            .executeTakeFirst();
          return {
            ok: false as const,
            reason: exists ? ('unavailable' as const) : ('not_found' as const),
            attempts: 1,
          };
        }

        await markSlotHeld(trx, slotId);
        return { ok: true as const, holdId: hold.id, expiresAt: hold.expiresAt, attempts: 1 };
      });
    } catch (err) {
      if (pgCode(err) === PG.UNIQUE_VIOLATION)
        return { ok: false, reason: 'conflict', attempts: 1 };
      throw err;
    }
  },
};
