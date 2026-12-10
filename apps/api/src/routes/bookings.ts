import { Router } from 'express';
import { createHoldSchema, rescheduleSchema } from '@medislot/shared';
import type { StrategyName } from '@medislot/shared';
import { z } from 'zod';
import { strategies } from '../booking/strategies/index.ts';
import {
  cancelAppointment,
  confirmHold,
  listMyAppointments,
  releaseHold,
  rescheduleAppointment,
} from '../booking/service.ts';
import type { AvailabilityCache } from '../cache/availability-cache.ts';
import type { DB } from '../db/database.ts';
import type { JobProducer } from '../jobs/producer.ts';
import { HttpError } from '../lib/errors.ts';
import { parseInput } from '../lib/validate.ts';
import { requireRole } from '../middleware/auth.ts';
import { idempotent } from '../middleware/idempotency.ts';
import { rateLimit } from '../middleware/rate-limit.ts';
import type { RateLimiter, RateLimits } from '../middleware/rate-limit.ts';

// Patient booking API under /api/bookings. Every state-changing route needs an
// Idempotency-Key, so network retries and double clicks are harmless.
//
// After each change has COMMITTED, the route tells the job producer what
// happened, and the producer queues the follow-up work (M4). The producer
// never throws: if Redis is down the booking still succeeds.

// M5: every change also invalidates the availability cache for the slot's
// doctor, and state-changing routes are rate limited per patient.

export type BookingRouteDeps = {
  db: DB;
  bookingStrategy: StrategyName;
  jobs: JobProducer;
  cache: AvailabilityCache;
  rateLimiter: RateLimiter;
  rateLimits: RateLimits;
};

const idParam = z.object({ id: z.uuid() });

export function bookingsRouter(deps: BookingRouteDeps): Router {
  const router = Router();
  router.use(requireRole('patient'));
  // Rate limit first, then idempotency: a flood of requests is refused before
  // it costs a database write each.
  const limited = rateLimit(
    deps.rateLimiter,
    'booking',
    deps.rateLimits.bookingPerUser,
    (_req, res) => res.locals.user!.id,
  );
  const once = [limited, idempotent(deps)];
  const wipe = (...slotIds: (string | null | undefined)[]) =>
    deps.cache.invalidateSlots(deps.db, slotIds);
  const strategy = strategies[deps.bookingStrategy];

  // Step 1: hold a slot for 5 minutes. This is the contested step.
  router.post('/holds', ...once, async (req, res) => {
    const { slotId } = parseInput(createHoldSchema, req.body);
    const result = await strategy.claimSlot(deps.db, { slotId, patientId: res.locals.user!.id });
    if (!result.ok) {
      if (result.reason === 'not_found') throw new HttpError(404, 'NOT_FOUND', 'Slot not found');
      throw new HttpError(409, 'SLOT_UNAVAILABLE', 'This slot is no longer available');
    }
    await wipe(slotId);
    // Tidy-up job at expiry time (correctness doesn't depend on it).
    await deps.jobs.holdCreated({ holdId: result.holdId, expiresAt: result.expiresAt });
    res.status(201).json({ hold: { id: result.holdId, slotId, expiresAt: result.expiresAt } });
  });

  // Step 2: confirm before the hold expires.
  router.post('/holds/:id/confirm', ...once, async (req, res) => {
    const { id } = parseInput(idParam, req.params);
    const appointment = await confirmHold(deps.db, id, res.locals.user!.id);
    await wipe(appointment.slotId);
    await deps.jobs.appointmentBooked({
      appointmentId: appointment.id,
      startsAt: appointment.startsAt,
    });
    res.status(201).json({ appointment });
  });

  // Give a hold back early. DELETE is idempotent by nature (no key needed):
  // deleting twice leaves the same result, the second just gets 404.
  router.delete('/holds/:id', limited, async (req, res) => {
    const { id } = parseInput(idParam, req.params);
    const slotId = await releaseHold(deps.db, id, res.locals.user!.id);
    await wipe(slotId);
    await deps.jobs.slotFreed(slotId);
    res.status(204).end();
  });

  router.get('/appointments', async (_req, res) => {
    res.json({ appointments: await listMyAppointments(deps.db, res.locals.user!.id) });
  });

  router.post('/appointments/:id/cancel', ...once, async (req, res) => {
    const { id } = parseInput(idParam, req.params);
    const appointment = await cancelAppointment(deps.db, id, res.locals.user!.id);
    await wipe(appointment.slotId);
    // The freed chair may go to someone on the waitlist. (Its queued reminders
    // stay in Redis but do nothing: they see status 'cancelled' and skip.)
    await deps.jobs.slotFreed(appointment.slotId);
    res.json({ appointment });
  });

  router.post('/appointments/:id/reschedule', ...once, async (req, res) => {
    const { id } = parseInput(idParam, req.params);
    const { newSlotId } = parseInput(rescheduleSchema, req.body);
    const { appointment, freedSlotId } = await rescheduleAppointment(
      deps.db,
      id,
      newSlotId,
      res.locals.user!.id,
    );
    await wipe(appointment.slotId, freedSlotId);
    await deps.jobs.appointmentBooked({
      appointmentId: appointment.id,
      startsAt: appointment.startsAt,
    });
    await deps.jobs.slotFreed(freedSlotId);
    res.status(201).json({ appointment });
  });

  return router;
}
