import { createServer } from 'node:http';
import { createApp } from './app.ts';
import { loadEnv } from './config/env.ts';
import { createAvailabilityCache, createNoCache } from './cache/availability-cache.ts';
import { createNoSearchCache, createSearchCache } from './cache/search-cache.ts';
import { createDatabase } from './db/database.ts';
import { createJobProducer, createQueues } from './jobs/producer.ts';
import { createDbPool, createDependencyChecks, createRedis } from './lib/dependencies.ts';
import { createSessionStore } from './lib/sessions.ts';
import { runShutdownHooks } from './lib/shutdown-hooks.ts';
import {
  createNoRateLimiter,
  createRateLimiter,
  DEFAULT_RATE_LIMITS,
} from './middleware/rate-limit.ts';

// Entry point: read config, open connections, start listening, and shut down
// cleanly when the platform asks us to stop.

const env = loadEnv();
const pool = createDbPool(env.databaseUrl, env.dbPoolMax);
const redis = createRedis(env.redisUrl);
const db = createDatabase(pool);
// The API only ADDS jobs; the worker process (apps/worker) runs them.
const queues = createQueues(redis);
const jobs = createJobProducer(queues);

const app = createApp({
  checks: createDependencyChecks(pool, redis),
  db,
  sessions: createSessionStore(redis),
  secureCookies: env.nodeEnv === 'production',
  slotHorizonDays: env.slotHorizonDays,
  bookingStrategy: env.bookingStrategy,
  jobs,
  queues,
  cache: env.availabilityCache
    ? createAvailabilityCache(redis, { ttlSeconds: env.availabilityCacheTtl })
    : createNoCache(),
  // RATE_LIMITS=off (local load tests only; refused in production by env.ts).
  rateLimiter: env.rateLimits ? createRateLimiter(redis) : createNoRateLimiter(),
  rateLimits: DEFAULT_RATE_LIMITS,
  trustProxyHops: env.trustProxyHops,
  searchCache:
    env.searchCacheTtl > 0
      ? createSearchCache(redis, { ttlSeconds: env.searchCacheTtl })
      : createNoSearchCache(),
  // The Lab reserves one pooled connection for its lock; the storm gets the rest.
  labPoolSize: Math.max(1, env.dbPoolMax - 1),
  demoReset: env.demoResetButton,
});
// We create the HTTP server ourselves (instead of app.listen) so we hold a
// handle to it for graceful shutdown.
const server = createServer(app);

server.listen(env.apiPort, () => {
  console.log(`MediSlot API listening on http://localhost:${env.apiPort}`);
});

// Graceful shutdown. Hosting platforms send SIGTERM before stopping a
// container (Ctrl+C sends SIGINT). We stop accepting new requests, let
// in-flight ones finish, then close the database and Redis connections.
// Without this, a booking that is half-way through could be cut off.
let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal} received, shutting down...`);

  // Safety net: if something hangs, exit anyway. 25s: an in-process worker
  // (free plan) may be finishing a job, and Render waits 30s before SIGKILL.
  setTimeout(() => process.exit(1), 25_000).unref();

  server.close(async () => {
    // e.g. the in-process background worker finishing its current job.
    await runShutdownHooks();
    // db.destroy() ends the pool Kysely wraps (the same pool the checks use).
    await jobs.close();
    await Promise.allSettled([db.destroy(), redis.quit()]);
    console.log('Shutdown complete');
    process.exit(0);
  });
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
