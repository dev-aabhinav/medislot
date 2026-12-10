import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import type { Database } from '../db/types.ts';

// Slot generation: turns weekly rules ("Mondays 09:00-13:00, 15-minute slots")
// into concrete bookable rows in `slots` ("2030-01-07 03:30Z to 03:45Z").
//
// Clinic analogy: every evening the receptionist looks at each doctor's weekly
// timetable and the leave notices, and draws the chairs for the coming days
// in the register.
//
// The whole thing is ONE SQL statement, so Postgres does the timezone work:
//   (local_date + local_time) AT TIME ZONE 'Asia/Kolkata'
// turns a clinic-local wall-clock time into a real UTC instant, using the
// timezone database built into Postgres (it knows every DST rule).

// Accepts the main connection or a transaction.
type Executor = Kysely<Database>;

export type GenerateSlotsOptions = {
  // Clinic-local dates, inclusive, as 'YYYY-MM-DD'.
  from: string;
  to: string;
  // Only this doctor; all doctors if omitted.
  doctorId?: string;
};

// Returns how many NEW slots were inserted. Safe to run any number of times:
// slots that already exist (or would overlap an existing one) are skipped by
// ON CONFLICT DO NOTHING, which also respects the slots_no_overlap
// exclusion constraint. That makes the daily job (M4) idempotent.
export async function generateSlots(db: Executor, opts: GenerateSlotsOptions): Promise<number> {
  const result = await sql`
    INSERT INTO slots (doctor_id, starts_at, ends_at)
    SELECT d.id, s.starts_at, s.starts_at + d.duration
    FROM (
      SELECT doctors.id, doctors.clinic_id,
             make_interval(mins => doctors.slot_duration_minutes) AS duration
      FROM doctors
      WHERE ${opts.doctorId ?? null}::uuid IS NULL OR doctors.id = ${opts.doctorId ?? null}::uuid
    ) AS d
    JOIN clinics c ON c.id = d.clinic_id
    -- One row per calendar day in the range (these are clinic-local dates).
    CROSS JOIN generate_series(${opts.from}::date, ${opts.to}::date, interval '1 day') AS day(local_day)
    -- The doctor's weekly blocks for that weekday (0 = Sunday).
    JOIN weekly_schedules w
      ON w.doctor_id = d.id AND w.day_of_week = extract(dow FROM day.local_day)
    -- Cut each block into back-to-back slots. Start and end are converted to
    -- UTC FIRST, then stepped in real minutes, so a DST jump is handled
    -- correctly (a block that loses an hour simply has fewer slots).
    CROSS JOIN LATERAL generate_series(
      (day.local_day::date + w.start_time) AT TIME ZONE c.timezone,
      ((day.local_day::date + w.end_time) AT TIME ZONE c.timezone) - d.duration,
      d.duration
    ) AS s(starts_at)
    -- Never create slots in the past...
    WHERE s.starts_at > now()
      -- ...or during leave / holidays.
      AND NOT EXISTS (
        SELECT 1 FROM schedule_exceptions e
        WHERE e.doctor_id = d.id
          AND tstzrange(e.starts_at, e.ends_at, '[)') && tstzrange(s.starts_at, s.starts_at + d.duration, '[)')
      )
    ON CONFLICT DO NOTHING
  `.execute(db);
  return Number(result.numAffectedRows ?? 0);
}

// 'YYYY-MM-DD' for today + offsetDays, in UTC. Generation ranges are padded by
// a day on each side, so the difference between UTC and clinic-local "today"
// never leaves a gap.
export function isoDate(offsetDays = 0, now = new Date()): string {
  const d = new Date(now.getTime() + offsetDays * 24 * 60 * 60 * 1000);
  return d.toISOString().slice(0, 10);
}

// Called after a doctor changes their weekly schedule, leave or slot length.
// Must run inside a transaction (the caller passes `trx`).
//
// 1. Lock the doctor's row, so two simultaneous schedule edits for the same
//    doctor run one after the other instead of interleaving.
// 2. Delete future slots that nobody is using: still 'available', no active
//    hold, and no appointment row at all (appointments keep their slot via a
//    RESTRICT foreign key, even cancelled ones, for history).
// 3. Generate again from the new rules. Slots that are booked or held stay
//    where they are; new slots that would overlap them are skipped.
//
// Returns how many future appointments fall outside the new availability,
// so the doctor can be told (they are NOT cancelled automatically).
export async function rebuildFutureSlots(
  trx: Executor,
  doctorId: string,
  horizonDays: number,
): Promise<{ removed: number; created: number; bookingsOutsideSchedule: number }> {
  await trx.selectFrom('doctors').select('id').where('id', '=', doctorId).forUpdate().execute();

  const deleted = await sql`
    DELETE FROM slots s
    WHERE s.doctor_id = ${doctorId}
      AND s.starts_at > now()
      AND s.status = 'available'
      AND NOT EXISTS (SELECT 1 FROM appointments a WHERE a.slot_id = s.id)
      AND NOT EXISTS (
        SELECT 1 FROM slot_holds h
        WHERE h.slot_id = s.id AND h.released_at IS NULL AND h.expires_at > now()
      )
  `.execute(trx);

  const created = await generateSlots(trx, {
    from: isoDate(-1),
    to: isoDate(horizonDays + 1),
    doctorId,
  });

  const outside = await sql<{ n: string }>`
    SELECT count(*) AS n
    FROM appointments a
    JOIN slots s ON s.id = a.slot_id
    JOIN doctors d ON d.id = a.doctor_id
    JOIN clinics c ON c.id = d.clinic_id
    WHERE a.doctor_id = ${doctorId}
      AND a.status = 'booked'
      AND s.starts_at > now()
      AND (
        -- inside a leave period...
        EXISTS (
          SELECT 1 FROM schedule_exceptions e
          WHERE e.doctor_id = a.doctor_id
            AND tstzrange(e.starts_at, e.ends_at, '[)') && tstzrange(s.starts_at, s.ends_at, '[)')
        )
        -- ...or not covered by any weekly block any more.
        OR NOT EXISTS (
          SELECT 1 FROM weekly_schedules w
          WHERE w.doctor_id = a.doctor_id
            AND w.day_of_week = extract(dow FROM s.starts_at AT TIME ZONE c.timezone)
            AND w.start_time <= (s.starts_at AT TIME ZONE c.timezone)::time
            AND w.end_time >= (s.ends_at AT TIME ZONE c.timezone)::time
        )
      )
  `.execute(trx);

  return {
    removed: Number(deleted.numAffectedRows ?? 0),
    created,
    bookingsOutsideSchedule: Number(outside.rows[0]?.n ?? 0),
  };
}
