import { Router } from 'express';
import { sql } from 'kysely';
import {
  createDoctorSchema,
  dayQuerySchema,
  updateClinicSchema,
  updateDoctorSchema,
} from '@medislot/shared';
import type { AdminDoctorDto, DayAppointmentDto } from '@medislot/shared';
import { z } from 'zod';
import type { AvailabilityCache } from '../cache/availability-cache.ts';
import type { DB } from '../db/database.ts';
import type { Queues } from '../jobs/producer.ts';
import { QUEUES } from '../jobs/queues.ts';
import type { QueueName } from '../jobs/queues.ts';
import { HttpError } from '../lib/errors.ts';
import { hashPassword } from '../lib/password.ts';
import { parseInput } from '../lib/validate.ts';
import { requireRole } from '../middleware/auth.ts';
import { localDayEnd, localDayStart } from '../services/availability.ts';
import { rebuildFutureSlots } from '../services/slots.ts';

// Clinic admin API (clinic admins only):
//   GET  /api/admin/clinic                          the clinic this admin manages
//   PATCH /api/admin/clinic                         edit name, city, address
//   GET  /api/admin/doctors                         this clinic's doctors
//   POST /api/admin/doctors                         create a doctor account
//   PATCH /api/admin/doctors/:id                    edit specialty, fee, slot length, bio
//   GET  /api/admin/bookings?date=                  every appointment in the clinic that day
//   GET  /api/admin/failed-jobs                     jobs that used up all retries
//   POST /api/admin/failed-jobs/:queue/:id/retry    try one again
//   GET  /api/admin/cache-stats                     availability cache hits/misses (this server)
// Every query is scoped to the admin's OWN clinic (looked up from their
// account), so an admin can never read or edit another clinic's data by
// guessing ids.
//
// Failed jobs are system-wide, not per clinic: in this demo every admin is
// also the operator. A real deployment would give this to an ops role.

const retryParams = z.object({
  queue: z.enum(Object.values(QUEUES) as [QueueName, ...QueueName[]]),
  id: z.string().min(1).max(200),
});

const UNIQUE_VIOLATION = '23505';
const idParam = z.object({ id: z.uuid() });

export function adminRouter(deps: {
  db: DB;
  queues: Queues | null;
  cache: AvailabilityCache;
  slotHorizonDays: number;
}): Router {
  const router = Router();
  router.use(requireRole('clinic_admin'));

  async function myClinicId(userId: string): Promise<string> {
    const row = await deps.db
      .selectFrom('clinic_admins')
      .select('clinic_id')
      .where('user_id', '=', userId)
      .executeTakeFirst();
    if (!row) throw new HttpError(404, 'NOT_FOUND', 'No clinic linked to this account');
    return row.clinic_id;
  }

  async function listDoctors(clinicId: string, doctorId?: string): Promise<AdminDoctorDto[]> {
    const { rows } = await sql<AdminDoctorDto>`
      SELECT d.id, u.full_name AS "fullName", u.email, d.specialty, d.bio,
             d.consultation_fee_paise AS "consultationFeePaise",
             d.slot_duration_minutes AS "slotDurationMinutes",
             (SELECT count(*)::int FROM appointments a JOIN slots s ON s.id = a.slot_id
              WHERE a.doctor_id = d.id AND a.status = 'booked' AND s.starts_at > now())
               AS "upcomingAppointments"
      FROM doctors d JOIN users u ON u.id = d.user_id
      WHERE d.clinic_id = ${clinicId}
        AND (${doctorId ?? null}::uuid IS NULL OR d.id = ${doctorId ?? null}::uuid)
      ORDER BY u.full_name
    `.execute(deps.db);
    return rows;
  }

  router.patch('/clinic', async (req, res) => {
    const input = parseInput(updateClinicSchema, req.body);
    const clinicId = await myClinicId(res.locals.user!.id);
    const clinic = await deps.db
      .updateTable('clinics')
      .set(input)
      .where('id', '=', clinicId)
      .returning(['id', 'name', 'city', 'address', 'timezone'])
      .executeTakeFirstOrThrow();
    res.json({ clinic });
  });

  router.get('/doctors', async (_req, res) => {
    res.json({ doctors: await listDoctors(await myClinicId(res.locals.user!.id)) });
  });

  // Create a doctor account in MY clinic. The doctor then sets their own
  // weekly schedule; until then they have no slots.
  router.post('/doctors', async (req, res) => {
    const input = parseInput(createDoctorSchema, req.body);
    const clinicId = await myClinicId(res.locals.user!.id);
    const passwordHash = await hashPassword(input.password);
    try {
      const doctorId = await deps.db.transaction().execute(async (trx) => {
        const user = await trx
          .insertInto('users')
          .values({
            email: input.email,
            password_hash: passwordHash,
            full_name: input.fullName,
            role: 'doctor',
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        const doctor = await trx
          .insertInto('doctors')
          .values({
            user_id: user.id,
            clinic_id: clinicId,
            specialty: input.specialty,
            bio: input.bio,
            consultation_fee_paise: input.consultationFeePaise,
            slot_duration_minutes: input.slotDurationMinutes,
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        return doctor.id;
      });
      res.status(201).json({ doctor: (await listDoctors(clinicId, doctorId))[0] });
    } catch (err) {
      if ((err as { code?: string }).code === UNIQUE_VIOLATION) {
        throw new HttpError(409, 'EMAIL_TAKEN', 'An account with this email already exists');
      }
      throw err;
    }
  });

  router.patch('/doctors/:id', async (req, res) => {
    const { id } = parseInput(idParam, req.params);
    const input = parseInput(updateDoctorSchema, req.body);
    const clinicId = await myClinicId(res.locals.user!.id);
    const slots = await deps.db.transaction().execute(async (trx) => {
      const updated = await trx
        .updateTable('doctors')
        .set({
          specialty: input.specialty,
          bio: input.bio,
          consultation_fee_paise: input.consultationFeePaise,
          slot_duration_minutes: input.slotDurationMinutes,
        })
        // clinic_id = mine: another clinic's doctor id simply isn't found.
        .where('id', '=', id)
        .where('clinic_id', '=', clinicId)
        .executeTakeFirst();
      if (updated.numUpdatedRows === 0n) throw new HttpError(404, 'NOT_FOUND', 'Doctor not found');
      // A new slot length means new future slots (booked ones are kept).
      if (input.slotDurationMinutes !== undefined) {
        return rebuildFutureSlots(trx, id, deps.slotHorizonDays);
      }
      return null;
    });
    await deps.cache.invalidateDoctors([id]);
    res.json({ doctor: (await listDoctors(clinicId, id))[0], slots });
  });

  router.get('/bookings', async (req, res) => {
    const { date } = parseInput(dayQuerySchema, req.query);
    const clinicId = await myClinicId(res.locals.user!.id);
    const { rows } = await sql<DayAppointmentDto>`
      SELECT a.id, a.status, s.starts_at AS "startsAt", s.ends_at AS "endsAt",
             p.full_name AS "patientName", d.id AS "doctorId", du.full_name AS "doctorName"
      FROM appointments a
      JOIN slots s ON s.id = a.slot_id
      JOIN users p ON p.id = a.patient_id
      JOIN doctors d ON d.id = a.doctor_id
      JOIN users du ON du.id = d.user_id
      JOIN clinics c ON c.id = d.clinic_id
      WHERE d.clinic_id = ${clinicId}
        AND s.starts_at >= ${localDayStart(date, 'c.timezone')}
        AND s.starts_at < ${localDayEnd(date, 'c.timezone')}
      ORDER BY s.starts_at, du.full_name
      LIMIT 500
    `.execute(deps.db);
    res.json({ date, appointments: rows });
  });

  router.get('/clinic', async (_req, res) => {
    const clinic = await deps.db
      .selectFrom('clinic_admins')
      .innerJoin('clinics', 'clinics.id', 'clinic_admins.clinic_id')
      .select(['clinics.id', 'clinics.name', 'clinics.city', 'clinics.address', 'clinics.timezone'])
      // A correlated subquery: count this clinic's doctors in the same query.
      .select((eb) =>
        eb
          .selectFrom('doctors')
          .select(eb.fn.countAll<string>().as('n'))
          .whereRef('doctors.clinic_id', '=', 'clinics.id')
          .as('doctorCount'),
      )
      .where('clinic_admins.user_id', '=', res.locals.user!.id)
      .executeTakeFirst();
    if (!clinic) throw new HttpError(404, 'NOT_FOUND', 'No clinic linked to this account');
    res.json({ clinic: { ...clinic, doctorCount: Number(clinic.doctorCount) } });
  });

  // Counters since this API process started (each server counts its own).
  router.get('/cache-stats', (_req, res) => {
    res.json({ availability: deps.cache.stats() });
  });

  // The "dead letter" list: a job lands here after its last retry fails (or
  // at once, for errors that retrying can't fix). Nothing is lost silently.
  router.get('/failed-jobs', async (_req, res) => {
    const queues = requireQueues(deps.queues);
    const lists = await Promise.all(
      Object.entries(queues).map(async ([name, queue]) => {
        const [count, jobs] = await Promise.all([queue.getFailedCount(), queue.getFailed(0, 49)]);
        return {
          count,
          jobs: jobs.map((job) => ({
            queue: name,
            id: job.id,
            name: job.name,
            // Jobs carry only ids, so showing the payload leaks no personal data.
            data: job.data,
            failedReason: job.failedReason,
            attemptsMade: job.attemptsMade,
            failedAt: job.finishedOn ? new Date(job.finishedOn).toISOString() : null,
          })),
        };
      }),
    );
    res.json({
      total: lists.reduce((n, l) => n + l.count, 0),
      jobs: lists.flatMap((l) => l.jobs),
    });
  });

  router.post('/failed-jobs/:queue/:id/retry', async (req, res) => {
    const queues = requireQueues(deps.queues);
    const { queue, id } = parseInput(retryParams, req.params);
    const job = await queues[queue].getJob(id);
    if (!job) throw new HttpError(404, 'NOT_FOUND', 'Job not found');
    if (!(await job.isFailed()))
      throw new HttpError(409, 'NOT_FAILED', 'Only failed jobs can be retried');
    // Moves it back to the waiting list with a fresh set of attempts.
    await job.retry();
    res.status(202).json({ retried: { queue, id } });
  });

  return router;
}

function requireQueues(queues: Queues | null): Queues {
  if (!queues) throw new HttpError(503, 'JOBS_UNAVAILABLE', 'The job queue is not configured');
  return queues;
}
