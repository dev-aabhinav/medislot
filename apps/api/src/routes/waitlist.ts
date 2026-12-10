import { Router } from 'express';
import { joinWaitlistSchema } from '@medislot/shared';
import { z } from 'zod';
import type { AvailabilityCache } from '../cache/availability-cache.ts';
import type { DB } from '../db/database.ts';
import type { JobProducer } from '../jobs/producer.ts';
import { parseInput } from '../lib/validate.ts';
import { requireRole } from '../middleware/auth.ts';
import { idempotent } from '../middleware/idempotency.ts';
import { rateLimit } from '../middleware/rate-limit.ts';
import type { RateLimiter, RateLimits } from '../middleware/rate-limit.ts';
import {
  acceptOffer,
  cancelWaitlistEntry,
  joinWaitlist,
  listMyWaitlist,
} from '../waitlist/service.ts';

// Patient waitlist API under /api/waitlist (patients only).
//   POST   /              join for { doctorId, date } (only if the day is full)
//   GET    /              my entries, with any open offer
//   POST   /:id/accept    accept my offer → appointment
//   DELETE /:id           leave the waitlist (an open offer goes to the next person)

const idParam = z.object({ id: z.uuid() });

export type WaitlistRouteDeps = {
  db: DB;
  jobs: JobProducer;
  cache: AvailabilityCache;
  rateLimiter: RateLimiter;
  rateLimits: RateLimits;
};

export function waitlistRouter(deps: WaitlistRouteDeps): Router {
  const router = Router();
  router.use(requireRole('patient'));
  // Shares the "booking" budget with the bookings routes (same key).
  const limited = rateLimit(
    deps.rateLimiter,
    'booking',
    deps.rateLimits.bookingPerUser,
    (_req, res) => res.locals.user!.id,
  );
  const once = [limited, idempotent(deps)];

  router.post('/', ...once, async (req, res) => {
    const { doctorId, date } = parseInput(joinWaitlistSchema, req.body);
    const entry = await joinWaitlist(deps.db, res.locals.user!.id, doctorId, date);
    res.status(201).json({ entry });
  });

  router.get('/', async (_req, res) => {
    res.json({ entries: await listMyWaitlist(deps.db, res.locals.user!.id) });
  });

  router.post('/:id/accept', ...once, async (req, res) => {
    const { id } = parseInput(idParam, req.params);
    const result = await acceptOffer(deps.db, id, res.locals.user!.id);
    await deps.cache.invalidateSlots(deps.db, [result.slotId]);
    await deps.jobs.appointmentBooked({
      appointmentId: result.appointmentId,
      startsAt: result.startsAt,
    });
    res.status(201).json({ appointmentId: result.appointmentId, entry: result.entry });
  });

  router.delete('/:id', limited, async (req, res) => {
    const { id } = parseInput(idParam, req.params);
    const { freedSlotId } = await cancelWaitlistEntry(deps.db, id, res.locals.user!.id);
    await deps.cache.invalidateSlots(deps.db, [freedSlotId]);
    if (freedSlotId) await deps.jobs.slotFreed(freedSlotId);
    res.status(204).end();
  });

  return router;
}
