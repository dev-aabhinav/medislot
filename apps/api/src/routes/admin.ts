import { Router } from 'express';
import { z } from 'zod';
import type { AvailabilityCache } from '../cache/availability-cache.ts';
import type { DB } from '../db/database.ts';
import type { Queues } from '../jobs/producer.ts';
import { QUEUES } from '../jobs/queues.ts';
import type { QueueName } from '../jobs/queues.ts';
import { HttpError } from '../lib/errors.ts';
import { parseInput } from '../lib/validate.ts';
import { requireRole } from '../middleware/auth.ts';

// Clinic admin API (clinic admins only):
//   GET  /api/admin/clinic                          the clinic this admin manages
//   GET  /api/admin/failed-jobs                     jobs that used up all retries
//   POST /api/admin/failed-jobs/:queue/:id/retry    try one again
//   GET  /api/admin/cache-stats                     availability cache hits/misses (this server)
// Doctor and booking management for admins arrives with the dashboards (M6).
//
// Failed jobs are system-wide, not per clinic: in this demo every admin is
// also the operator. A real deployment would give this to an ops role.

const retryParams = z.object({
  queue: z.enum(Object.values(QUEUES) as [QueueName, ...QueueName[]]),
  id: z.string().min(1).max(200),
});

export function adminRouter(deps: {
  db: DB;
  queues: Queues | null;
  cache: AvailabilityCache;
}): Router {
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
