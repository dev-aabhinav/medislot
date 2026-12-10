import { Router } from 'express';
import { labRunSchema, STRATEGIES } from '@medislot/shared';
import type { LabEvent, StrategyName } from '@medislot/shared';
import type { AvailabilityCache } from '../cache/availability-cache.ts';
import type { DB } from '../db/database.ts';
import { HttpError } from '../lib/errors.ts';
import { parseInput } from '../lib/validate.ts';
import { requireAuth } from '../middleware/auth.ts';
import { rateLimit } from '../middleware/rate-limit.ts';
import type { RateLimiter, RateLimits } from '../middleware/rate-limit.ts';
import { runLab } from '../lab/service.ts';

// POST /api/lab/runs { slotId, strategy: 'optimistic' | … | 'all', requests }
// Any logged-in user. The answer is STREAMED as newline-delimited JSON
// (one event per line), so the page can draw progress while the storm runs:
//   {"type":"start",…}\n {"type":"progress",…}\n … {"type":"result",…}\n {"type":"done"}\n
// Errors found before streaming starts (bad input, slot taken) are normal
// JSON errors; after that they arrive as an {"type":"error"} line.

export type LabRouteDeps = {
  db: DB;
  cache: AvailabilityCache;
  rateLimiter: RateLimiter;
  rateLimits: RateLimits;
  labPoolSize: number;
};

export function labRouter(deps: LabRouteDeps): Router {
  const router = Router();
  router.use(requireAuth);
  // Each run can create 500 holds' worth of database work: keep it rare.
  const limited = rateLimit(
    deps.rateLimiter,
    'lab',
    deps.rateLimits.labPerUser,
    (_req, res) => res.locals.user!.id,
  );

  router.post('/runs', limited, async (req, res) => {
    const input = parseInput(labRunSchema, req.body);
    const names: StrategyName[] = input.strategy === 'all' ? [...STRATEGIES] : [input.strategy];

    let started = false;
    const emit = (event: LabEvent) => {
      if (!started) {
        started = true;
        res.status(200);
        res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
        // Tell proxies not to buffer the stream (they'd hold every line until the end).
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('X-Accel-Buffering', 'no');
        res.flushHeaders();
      }
      res.write(`${JSON.stringify(event)}\n`);
    };

    try {
      await runLab(
        { db: deps.db, cache: deps.cache, poolSize: deps.labPoolSize },
        { slotId: input.slotId, strategies: names, requests: input.requests },
        emit,
      );
      emit({ type: 'done' });
      res.end();
    } catch (err) {
      if (!started) throw err; // normal JSON error via the error handler
      const message = err instanceof HttpError ? err.message : 'Lab run failed';
      if (!(err instanceof HttpError)) console.error(err);
      emit({ type: 'error', message });
      res.end();
    }
  });

  return router;
}
