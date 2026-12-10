import { Router } from 'express';
import type { DB } from '../db/database.ts';
import { HttpError } from '../lib/errors.ts';
import { requireRole } from '../middleware/auth.ts';

// GET /api/admin/clinic  (clinic admins only): the clinic this admin manages.
// Doctor and booking management for admins arrives with the dashboards (M6).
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
