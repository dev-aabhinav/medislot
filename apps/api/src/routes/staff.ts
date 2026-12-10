import { Router } from 'express';
import type { DB } from '../db/database.ts';
import { HttpError } from '../lib/errors.ts';
import { requireRole } from '../middleware/auth.ts';

// First role-protected endpoints. Real dashboards come later (M2, M6);
// these prove the role checks work end to end.

// GET /api/doctor/profile  (doctors only): the doctor's own profile + clinic.
export function doctorRouter(deps: { db: DB }): Router {
  const router = Router();
  router.use(requireRole('doctor')); // applies to every route below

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
      ])
      .where('doctors.user_id', '=', res.locals.user!.id)
      .executeTakeFirst();
    if (!profile) throw new HttpError(404, 'NOT_FOUND', 'No doctor profile for this account');
    res.json({ doctor: profile });
  });

  return router;
}

// GET /api/admin/clinic  (clinic admins only): the clinic this admin manages.
export function adminRouter(deps: { db: DB }): Router {
  const router = Router();
  router.use(requireRole('clinic_admin'));

  router.get('/clinic', async (_req, res) => {
    const clinic = await deps.db
      .selectFrom('clinic_admins')
      .innerJoin('clinics', 'clinics.id', 'clinic_admins.clinic_id')
      .select(['clinics.id', 'clinics.name', 'clinics.city', 'clinics.timezone'])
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

  return router;
}
