import cookieParser from 'cookie-parser';
import express from 'express';
import type { ErrorRequestHandler, Express } from 'express';
import type { StrategyName } from '@medislot/shared';
import type { AvailabilityCache } from './cache/availability-cache.ts';
import { createNoSearchCache } from './cache/search-cache.ts';
import type { SearchCache } from './cache/search-cache.ts';
import type { DB } from './db/database.ts';
import type { JobProducer, Queues } from './jobs/producer.ts';
import type { DependencyChecks } from './lib/dependencies.ts';
import { HttpError } from './lib/errors.ts';
import type { SessionStore } from './lib/sessions.ts';
import { loadUser } from './middleware/auth.ts';
import type { RateLimiter, RateLimits } from './middleware/rate-limit.ts';
import { authRouter } from './routes/auth.ts';
import { bookingsRouter } from './routes/bookings.ts';
import { demoRouter } from './routes/demo.ts';
import { healthRouter } from './routes/health.ts';
import { adminRouter } from './routes/admin.ts';
import { catalogRouter } from './routes/catalog.ts';
import { doctorRouter } from './routes/doctor.ts';
import { labRouter } from './routes/lab.ts';
import { waitlistRouter } from './routes/waitlist.ts';

// Builds the Express app but does NOT start listening. server.ts does that.
// Keeping them apart lets tests call routes in memory (via Supertest) with
// fake dependencies, without opening a port.

export type AppDependencies = {
  checks: DependencyChecks;
  db: DB;
  sessions: SessionStore;
  // true in production (HTTPS). Local http://localhost needs false.
  secureCookies: boolean;
  // How many days ahead slots are generated when a doctor edits their schedule.
  slotHorizonDays: number;
  // Which double-booking strategy POST /api/bookings/holds uses.
  bookingStrategy: StrategyName;
  // Queues follow-up jobs (hold expiry, reminders, waitlist) after a change.
  jobs: JobProducer;
  // The BullMQ queues themselves, for the admin failed-jobs view. null in
  // tests that don't need it.
  queues: Queues | null;
  // M5: availability cache (or createNoCache()), and rate limiting.
  cache: AvailabilityCache;
  rateLimiter: RateLimiter;
  rateLimits: RateLimits;
  // How many proxies sit in front of the API (0 locally). Needed so req.ip
  // is the real client and not the hosting platform's load balancer.
  trustProxyHops?: number;
  // DB pool size, shown in Concurrency Lab results (requests queue for it).
  labPoolSize?: number;
  // M7: short TTL cache for doctor search. Leave out for no caching (tests).
  searchCache?: SearchCache;
  // M9: the public demo's "Reset demo data" button (DEMO_RESET_BUTTON). Off unless set.
  demoReset?: boolean;
};

export function createApp(deps: AppDependencies): Express {
  const app = express();

  // Hide the "X-Powered-By: Express" header: no need to tell attackers our stack.
  app.disable('x-powered-by');
  // Trust exactly N hops of X-Forwarded-For, never "all": otherwise a client
  // could send a fake X-Forwarded-For header and dodge per-IP rate limits.
  if (deps.trustProxyHops) app.set('trust proxy', deps.trustProxyHops);
  // Parse JSON request bodies; refuse anything over 100kb (simple abuse guard).
  app.use(express.json({ limit: '100kb' }));
  // Reads the Cookie header into req.cookies.
  app.use(cookieParser());

  // Health checks stay outside the session middleware: the platform calls
  // them every few seconds and they must not touch the users table.
  app.use('/api/health', healthRouter(deps.checks));

  app.use('/api', loadUser(deps));
  app.use('/api/auth', authRouter(deps));
  app.use('/api/doctor', doctorRouter(deps));
  app.use('/api/admin', adminRouter(deps));
  app.use('/api/bookings', bookingsRouter(deps));
  app.use('/api/waitlist', waitlistRouter(deps));
  app.use('/api/demo', demoRouter({ ...deps, demoReset: deps.demoReset ?? false }));
  app.use('/api/lab', labRouter({ ...deps, labPoolSize: deps.labPoolSize ?? 10 }));
  app.use(
    '/api',
    catalogRouter({ ...deps, searchCache: deps.searchCache ?? createNoSearchCache() }),
  );

  // Runs only if no route above answered: always reply in JSON, never HTML.
  app.use((_req, res) => {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found' } });
  });

  // Express recognises an error handler by its 4 arguments. In Express 5,
  // a rejected promise in an async route lands here automatically.
  const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
    // Expected failures we threw on purpose: send their status and message.
    if (err instanceof HttpError) {
      res.status(err.status).json({
        error: { code: err.code, message: err.message, details: err.details },
      });
      return;
    }
    // Errors from express.json(): malformed JSON or a body that is too big.
    if (err?.type === 'entity.parse.failed') {
      res.status(400).json({ error: { code: 'INVALID_JSON', message: 'Body is not valid JSON' } });
      return;
    }
    if (err?.type === 'entity.too.large') {
      res.status(413).json({ error: { code: 'TOO_LARGE', message: 'Request body too large' } });
      return;
    }
    // Anything else is a bug. Log it; never send internals (stack, SQL) to the client.
    console.error(err);
    res.status(500).json({ error: { code: 'INTERNAL', message: 'Something went wrong' } });
  };
  app.use(errorHandler);

  return app;
}
