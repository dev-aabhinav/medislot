import { sql } from 'kysely';

// What "bookable" means, in ONE place. A slot is bookable when:
//   - it is in the future,
//   - its status is 'available', or 'held' by a hold that has since expired,
//   - nobody holds it right now (a hold past expires_at no longer counts,
//     even if the cleanup job hasn't run yet: correctness doesn't depend on Redis),
//   - it has no 'booked' appointment.
// The status column and the hold/appointment rows are checked together, so the
// answer stays right whichever concurrency strategy (M3) updated what.
export function bookableSlot(alias: string) {
  const s = sql.ref(alias);
  return sql<boolean>`(
    ${s}.starts_at > now()
    AND ${s}.status IN ('available', 'held')
    AND NOT EXISTS (
      SELECT 1 FROM slot_holds h
      WHERE h.slot_id = ${s}.id AND h.released_at IS NULL AND h.expires_at > now()
    )
    AND NOT EXISTS (
      SELECT 1 FROM appointments a WHERE a.slot_id = ${s}.id AND a.status = 'booked'
    )
  )`;
}

// The UTC instants where a clinic-local calendar day starts and ends.
// For Asia/Kolkata, 2030-01-07 runs from 2030-01-06T18:30Z to 2030-01-07T18:30Z.
// `date::timestamp AT TIME ZONE tz` = "midnight of that date, in that zone".
export function localDayStart(date: string, timezoneColumn: string) {
  return sql`(${date}::date::timestamp AT TIME ZONE ${sql.ref(timezoneColumn)})`;
}
export function localDayEnd(date: string, timezoneColumn: string) {
  return sql`((${date}::date + 1)::timestamp AT TIME ZONE ${sql.ref(timezoneColumn)})`;
}
