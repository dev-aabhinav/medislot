import type { Redis } from 'ioredis';
import { sql } from 'kysely';
import type { DB } from '../db/database.ts';
import { withTimeout } from '../lib/with-timeout.ts';

// Redis cache for "which slots does Dr X have on date D?" (the calendar view,
// the most-read endpoint in a booking app).
//
// Clinic analogy: the WHITEBOARD by the entrance listing free chairs. Reading
// it is quicker than opening the register. Whenever the register changes for a
// doctor, the receptionist wipes that doctor's part of the board.
//
// THE RULE: the whiteboard is only for LOOKING. Booking never trusts it: a
// hold always goes to Postgres, where the constraints decide. So the worst a
// stale cache can do is show a slot as free that turns out taken (the hold
// gets a 409) or hide a free slot for up to TTL seconds. It can never cause a
// double booking.
//
// Pattern: CACHE-ASIDE (lazy loading). Read: try Redis; on a miss, query
// Postgres and store the answer with a TTL. Write: change Postgres, then
// INVALIDATE (never update) the cache.
//
// Invalidation by VERSION NUMBER instead of deleting keys:
//   key = avail:v1:<global version>:<doctor version>:<doctorId>:<date>
// Invalidating a doctor = INCR their version: one O(1) command wipes every
// date at once, and old keys simply expire. It also closes the classic
// cache-aside race:
//   1. reader reads version 7, queries Postgres (old data)...
//   2. writer commits a booking and bumps the version to 8
//   3. reader stores its OLD data under version 7
// Nobody reads version 7 any more, so the stale entry is never served. With
// plain "DEL key", step 3 would put stale data back for a full TTL.
// The GLOBAL version is for changes touching every doctor (the nightly slot
// generation).

export type CacheStats = { hits: number; misses: number; errors: number; invalidations: number };

export interface AvailabilityCache {
  // Returns the cached value, or computes it with `load`, stores and returns it.
  getOrLoad<T>(
    doctorId: string,
    date: string,
    load: () => Promise<T>,
  ): Promise<{ value: T; hit: boolean }>;
  invalidateDoctors(doctorIds: Iterable<string>): Promise<void>;
  // For callers that only know slots (most booking code): looks up the doctors.
  invalidateSlots(db: DB, slotIds: Iterable<string | null | undefined>): Promise<void>;
  invalidateAll(): Promise<void>;
  stats(): CacheStats & { hitRate: number | null };
  resetStats(): void;
}

export type CacheOptions = {
  // Short on purpose: anything we forget to invalidate fixes itself quickly,
  // and slots passing into the past drop out within this window.
  ttlSeconds?: number;
  // Redis must answer within this, or we skip the cache (fail open to Postgres).
  timeoutMs?: number;
  // Namespaces keys (tests use a random one).
  prefix?: string;
  log?: (line: string) => void;
};

export function createAvailabilityCache(redis: Redis, opts: CacheOptions = {}): AvailabilityCache {
  const ttl = opts.ttlSeconds ?? 30;
  const timeoutMs = opts.timeoutMs ?? 200;
  const p = opts.prefix ?? 'avail';
  const log = opts.log ?? ((m: string) => console.error(m));
  // Counters live in this process's memory: zero cost per request. With
  // several API servers each reports its own numbers.
  const counters: CacheStats = { hits: 0, misses: 0, errors: 0, invalidations: 0 };

  const globalVersionKey = `${p}:ver:all`;
  const doctorVersionKey = (doctorId: string) => `${p}:ver:doctor:${doctorId}`;

  const cache: AvailabilityCache = {
    async getOrLoad<T>(doctorId: string, date: string, load: () => Promise<T>) {
      let key: string | null;
      try {
        // Both versions in ONE round trip. A missing version counts as 0.
        const [g, d] = await withTimeout(
          redis.mget(globalVersionKey, doctorVersionKey(doctorId)),
          timeoutMs,
        );
        key = `${p}:v1:${g ?? 0}:${d ?? 0}:${doctorId}:${date}`;
        const cached = await withTimeout(redis.get(key), timeoutMs);
        if (cached !== null) {
          counters.hits++;
          return { value: JSON.parse(cached) as T, hit: true };
        }
      } catch (err) {
        // Redis slow or down: serve from Postgres. Slower, never wrong.
        counters.errors++;
        log(`[cache] read skipped: ${(err as Error).message}`);
        key = null;
      }

      counters.misses++;
      const value = await load();
      if (key) {
        // EX = expire after ttl seconds. Fire-and-forget would be faster, but
        // awaiting keeps tests deterministic; it's one cheap command.
        await withTimeout(redis.set(key, JSON.stringify(value), 'EX', ttl), timeoutMs).catch(
          (err: Error) => {
            counters.errors++;
            log(`[cache] write skipped: ${err.message}`);
          },
        );
      }
      return { value, hit: false };
    },

    async invalidateDoctors(doctorIds) {
      const ids = [...new Set(doctorIds)];
      if (!ids.length) return;
      try {
        // MULTI: all INCRs sent and applied together. The version keys get a
        // long TTL too, so doctors deleted long ago don't leave keys forever.
        const tx = redis.multi();
        for (const id of ids) tx.incr(doctorVersionKey(id)).expire(doctorVersionKey(id), 7 * 86400);
        await withTimeout(tx.exec(), timeoutMs * 5);
        counters.invalidations += ids.length;
      } catch (err) {
        // If we can't invalidate, the TTL bounds how long the board is stale.
        counters.errors++;
        log(
          `[cache] invalidation failed (entries expire within ${ttl}s): ${(err as Error).message}`,
        );
      }
    },

    async invalidateSlots(db, slotIds) {
      const ids = [...new Set([...slotIds].filter((s): s is string => !!s))];
      if (!ids.length) return;
      const { rows } = await sql<{ doctorId: string }>`
        SELECT DISTINCT doctor_id AS "doctorId" FROM slots WHERE id = ANY(${ids}::uuid[])
      `.execute(db);
      await cache.invalidateDoctors(rows.map((r) => r.doctorId));
    },

    async invalidateAll() {
      try {
        await withTimeout(redis.incr(globalVersionKey), timeoutMs);
        counters.invalidations++;
      } catch (err) {
        counters.errors++;
        log(`[cache] global invalidation failed: ${(err as Error).message}`);
      }
    },

    stats() {
      const total = counters.hits + counters.misses;
      return { ...counters, hitRate: total ? counters.hits / total : null };
    },

    resetStats() {
      Object.assign(counters, { hits: 0, misses: 0, errors: 0, invalidations: 0 });
    },
  };
  return cache;
}

// No caching at all: every read goes to Postgres. Used by tests that change
// rows directly with SQL, and as the "before" side of the benchmark.
export function createNoCache(): AvailabilityCache {
  let misses = 0;
  return {
    async getOrLoad(_d, _date, load) {
      misses++;
      return { value: await load(), hit: false };
    },
    async invalidateDoctors() {},
    async invalidateSlots() {},
    async invalidateAll() {},
    stats: () => ({ hits: 0, misses, errors: 0, invalidations: 0, hitRate: misses ? 0 : null }),
    resetStats: () => {
      misses = 0;
    },
  };
}
