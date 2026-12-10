import { sql } from 'kysely';

// SQL condition for "bookable": in the future, status available (or held by
// an expired hold), no unexpired hold, no booked appointment. Expiry is checked
// here, so it doesn't depend on the cleanup job having run.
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
