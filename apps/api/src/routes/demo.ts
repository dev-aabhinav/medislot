import { Router } from 'express';
import type { AvailabilityCache } from '../cache/availability-cache.ts';
import type { DB } from '../db/database.ts';
import { HttpError } from '../lib/errors.ts';
import { rateLimit } from '../middleware/rate-limit.ts';
import type { RateLimiter, RateLimits } from '../middleware/rate-limit.ts';
import { SESSION_COOKIE } from '../middleware/auth.ts';
import { resetDemo } from '../services/demo-reset.ts';

// The public demo's "Reset demo data" button (M9).
//
//   GET  /api/demo        -> { resetEnabled }   (the footer asks before showing the button)
//   POST /api/demo/reset  -> wipe and reload the fake demo data
//
// Only exists when DEMO_RESET_BUTTON=on (render.yaml). Anyone may press it:
// it's a demo with public passwords, and the data is fake. The guard is a
// GLOBAL rate limit (once per 10 minutes for the whole site), so a visitor
// can't keep wiping the demo while someone else is using it.

export function demoRouter(deps: {
  db: DB;
  cache: AvailabilityCache;
  rateLimiter: RateLimiter;
  rateLimits: RateLimits;
  slotHorizonDays: number;
  secureCookies: boolean;
  demoReset: boolean;
}): Router {
  const router = Router();

  router.get('/', (_req, res) => {
    res.json({ resetEnabled: deps.demoReset });
  });

  router.post(
    '/reset',
    (req, _res, next) => {
      if (!deps.demoReset) throw new HttpError(404, 'NOT_FOUND', 'Route not found');
      // No login is needed, so a hostile page could try to make visitors'
      // browsers press the button with a plain HTML form. Forms can't send
      // JSON across sites without the browser asking our permission first
      // (CORS preflight), so requiring JSON blocks that.
      if (!req.is('application/json')) {
        throw new HttpError(415, 'JSON_REQUIRED', 'Send Content-Type: application/json');
      }
      next();
    },
    // Same key for every caller = one budget for the whole site.
    rateLimit(deps.rateLimiter, 'demo-reset', deps.rateLimits.demoReset, () => 'all'),
    async (_req, res) => {
      const result = await resetDemo({
        db: deps.db,
        cache: deps.cache,
        horizonDays: deps.slotHorizonDays,
      });
      // The caller's user row is gone; drop their cookie too.
      res.clearCookie(SESSION_COOKIE, {
        httpOnly: true,
        secure: deps.secureCookies,
        sameSite: 'lax',
        path: '/',
      });
      res.json({ reset: true, ...result });
    },
  );

  return router;
}
