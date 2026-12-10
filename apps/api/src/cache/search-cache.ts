import { createHash } from 'node:crypto';
import type { Redis } from 'ioredis';
import { withTimeout } from '../lib/with-timeout.ts';

// A short-lived cache for doctor SEARCH results (GET /api/doctors).
//
// Why (M7 mixed load test): with bookings happening every second, the doctor
// search was 47% of all Postgres time (one LATERAL query per page view, each
// finding every doctor's next free slot). Postgres was the bottleneck.
//
// Clinic analogy: a printed "next free appointment per doctor" sheet at the
// door, reprinted every few seconds. The receptionist doesn't redo it for
// every visitor who glances at it.
//
// Why TTL only, no invalidation: the result mixes every doctor's slots, so
// ANY booking anywhere would wipe it, which under load means always. Instead
// it may be a few seconds old. That is safe: it's a hint for browsing.
// Holding a slot always checks Postgres (same rule as the availability
// cache: cache reads, never decisions).
//
// Fails open like the availability cache: Redis slow/down → query Postgres.

export type SearchCache = {
  getOrLoad<T>(
    query: Record<string, unknown>,
    load: () => Promise<T>,
  ): Promise<{ value: T; hit: boolean }>;
};

export function createSearchCache(
  redis: Redis,
  opts: { ttlSeconds: number; prefix?: string; timeoutMs?: number; log?: (line: string) => void },
): SearchCache {
  const prefix = opts.prefix ?? 'search';
  const timeoutMs = opts.timeoutMs ?? 200;
  const log = opts.log ?? ((m: string) => console.error(m));
  return {
    async getOrLoad<T>(query: Record<string, unknown>, load: () => Promise<T>) {
      // Same filters in any order = same key: sort the entries, drop empty ones.
      const normalized = Object.entries(query)
        .filter(([, v]) => v !== undefined && v !== null && v !== '')
        .sort(([a], [b]) => a.localeCompare(b));
      const key = `${prefix}:v1:${createHash('sha1').update(JSON.stringify(normalized)).digest('hex')}`;
      try {
        const cached = await withTimeout(redis.get(key), timeoutMs);
        if (cached !== null) return { value: JSON.parse(cached) as T, hit: true };
      } catch (err) {
        log(`[search-cache] read skipped: ${(err as Error).message}`);
      }
      const value = await load();
      await withTimeout(
        redis.set(key, JSON.stringify(value), 'EX', opts.ttlSeconds),
        timeoutMs,
      ).catch((err: Error) => log(`[search-cache] write skipped: ${err.message}`));
      return { value, hit: false };
    },
  };
}

// No caching (tests, and SEARCH_CACHE_TTL=0).
export function createNoSearchCache(): SearchCache {
  return {
    async getOrLoad(_query, load) {
      return { value: await load(), hit: false };
    },
  };
}
