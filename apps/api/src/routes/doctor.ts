import { Router } from 'express';
import { createExceptionSchema, dayQuerySchema, putWeeklyScheduleSchema } from '@medislot/shared';
import type { DayAppointmentDto, WeeklyBlock } from '@medislot/shared';
import { sql } from 'kysely';
import { z } from 'zod';
import type { AvailabilityCache } from '../cache/availability-cache.ts';
import type { DB } from '../db/database.ts';
import { HttpError } from '../lib/errors.ts';
import { parseInput } from '../lib/validate.ts';
import { requireRole } from '../middleware/auth.ts';
import { localDayEnd, localDayStart } from '../services/availability.ts';
import { rebuildFutureSlots } from '../services/slots.ts';

// Everything a doctor manages about their own availability.
// All routes act on the LOGGED-IN doctor; no doctor id is ever taken from
// the URL, so one doctor can't edit another's schedule.

export type DoctorRouteDeps = { db: DB; slotHorizonDays: number; cache: AvailabilityCache };

// Postgres returns time as '09:00:00'; the API speaks 'HH:MM'.
const hhmm = (t: string) => t.slice(0, 5);

// Built once, not per request (see catalog.ts).
const idParams = z.object({ id: z.uuid() });

export function doctorRouter(deps: DoctorRouteDeps): Router {
  const router = Router();
  router.use(requireRole('doctor'));

  async function myDoctorId(userId: string): Promise<string> {
    const row = await deps.db
      .selectFrom('doctors')
      .select('id')
      .where('user_id', '=', userId)
      .executeTakeFirst();
    if (!row) throw new HttpError(404, 'NOT_FOUND', 'No doctor profile for this account');
    return row.id;
  }

  router.get('/profile', async (_req, res) => {
    const profile = await deps.db
      .selectFrom('doctors')
      .innerJoin('clinics', 'clinics.id', 'doctors.clinic_id')
      .select([
        'doctors.id',
        'doctors.specialty',
        'doctors.bio',
        'doctors.consultation_fee_paise as consultationFeePaise',
        'doctors.slot_duration_minutes as slotDurationMinutes',
        'clinics.id as clinicId',
        'clinics.name as clinicName',
        'clinics.timezone as clinicTimezone',
      ])
      .where('doctors.user_id', '=', res.locals.user!.id)
      .executeTakeFirst();
    if (!profile) throw new HttpError(404, 'NOT_FOUND', 'No doctor profile for this account');
    res.json({ doctor: profile });
  });

  // GET /api/doctor/appointments?date=YYYY-MM-DD: my day, in clinic-local
  // terms (M6 doctor dashboard). Cancelled ones are included and marked, so
  // the doctor sees why a gap appeared.
  router.get('/appointments', async (req, res) => {
    const { date } = parseInput(dayQuerySchema, req.query);
    const doctorId = await myDoctorId(res.locals.user!.id);
    const { rows } = await sql<DayAppointmentDto>`
      SELECT a.id, a.status, s.starts_at AS "startsAt", s.ends_at AS "endsAt",
             p.full_name AS "patientName", d.id AS "doctorId", du.full_name AS "doctorName"
      FROM appointments a
      JOIN slots s ON s.id = a.slot_id
      JOIN users p ON p.id = a.patient_id
      JOIN doctors d ON d.id = a.doctor_id
      JOIN users du ON du.id = d.user_id
      JOIN clinics c ON c.id = d.clinic_id
      WHERE a.doctor_id = ${doctorId}
        AND s.starts_at >= ${localDayStart(date, 'c.timezone')}
        AND s.starts_at < ${localDayEnd(date, 'c.timezone')}
      ORDER BY s.starts_at, a.booked_at
    `.execute(deps.db);
    res.json({ date, appointments: rows });
  });

  // ---- Weekly schedule -----------------------------------------------------

  router.get('/schedule', async (_req, res) => {
    const doctorId = await myDoctorId(res.locals.user!.id);
    const rows = await deps.db
      .selectFrom('weekly_schedules')
      .select(['day_of_week', 'start_time', 'end_time'])
      .where('doctor_id', '=', doctorId)
      .orderBy('day_of_week')
      .orderBy('start_time')
      .execute();
    const blocks: WeeklyBlock[] = rows.map((r) => ({
      dayOfWeek: r.day_of_week,
      startTime: hhmm(r.start_time),
      endTime: hhmm(r.end_time),
    }));
    res.json({ blocks });
  });

  // Replaces the WHOLE weekly schedule (PUT = "here is the new full version").
  // Simpler and safer than patching individual blocks: the result is exactly
  // what the doctor sees on screen.
  router.put('/schedule', async (req, res) => {
    const input = parseInput(putWeeklyScheduleSchema, req.body);
    const doctorId = await myDoctorId(res.locals.user!.id);

    // One transaction: delete old blocks, insert new ones, rebuild slots.
    // If anything fails, the old schedule and slots are untouched.
    const result = await deps.db.transaction().execute(async (trx) => {
      await trx.deleteFrom('weekly_schedules').where('doctor_id', '=', doctorId).execute();
      if (input.blocks.length > 0) {
        await trx
          .insertInto('weekly_schedules')
          .values(
            input.blocks.map((b) => ({
              doctor_id: doctorId,
              day_of_week: b.dayOfWeek,
              start_time: b.startTime,
              end_time: b.endTime,
            })),
          )
          .execute();
      }
      return rebuildFutureSlots(trx, doctorId, deps.slotHorizonDays);
    });
    // The doctor's slots changed: wipe their part of the whiteboard.
    await deps.cache.invalidateDoctors([doctorId]);

    res.json({ blocks: input.blocks, slots: result });
  });

  // ---- Leave and holidays --------------------------------------------------

  router.get('/exceptions', async (_req, res) => {
    const doctorId = await myDoctorId(res.locals.user!.id);
    const rows = await deps.db
      .selectFrom('schedule_exceptions')
      .select(['id', 'kind', 'starts_at as startsAt', 'ends_at as endsAt', 'reason'])
      .where('doctor_id', '=', doctorId)
      .where('ends_at', '>', new Date()) // only current and upcoming
      .orderBy('starts_at')
      .execute();
    res.json({ exceptions: rows });
  });

  router.post('/exceptions', async (req, res) => {
    const input = parseInput(createExceptionSchema, req.body);
    const doctorId = await myDoctorId(res.locals.user!.id);

    const result = await deps.db.transaction().execute(async (trx) => {
      const exception = await trx
        .insertInto('schedule_exceptions')
        .values({
          doctor_id: doctorId,
          kind: input.kind,
          starts_at: input.startsAt,
          ends_at: input.endsAt,
          reason: input.reason,
        })
        .returning(['id', 'kind', 'starts_at as startsAt', 'ends_at as endsAt', 'reason'])
        .executeTakeFirstOrThrow();
      // Free slots inside the leave disappear; booked ones stay and are counted.
      const slots = await rebuildFutureSlots(trx, doctorId, deps.slotHorizonDays);
      return { exception, slots };
    });
    await deps.cache.invalidateDoctors([doctorId]);

    res.status(201).json(result);
  });

  router.delete('/exceptions/:id', async (req, res) => {
    const { id } = parseInput(idParams, req.params);
    const doctorId = await myDoctorId(res.locals.user!.id);

    const slots = await deps.db.transaction().execute(async (trx) => {
      // `doctor_id = me` in the WHERE: deleting someone else's leave by
      // guessing its id just finds nothing.
      const deleted = await trx
        .deleteFrom('schedule_exceptions')
        .where('id', '=', id)
        .where('doctor_id', '=', doctorId)
        .executeTakeFirst();
      if (deleted.numDeletedRows === 0n) {
        throw new HttpError(404, 'NOT_FOUND', 'Leave entry not found');
      }
      // Slots that were skipped because of the leave are generated again.
      return rebuildFutureSlots(trx, doctorId, deps.slotHorizonDays);
    });
    await deps.cache.invalidateDoctors([doctorId]);

    res.json({ slots });
  });

  return router;
}
