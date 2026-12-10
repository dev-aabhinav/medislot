import { createHash } from 'node:crypto';
import type { Redis } from 'ioredis';
import { withTimeout } from '../lib/with-timeout.ts';

// Short TTL cache for GET /api/doctors. In the mixed k6 run this query was
// 47% of Postgres time. No invalidation: results span every doctor, so any
// booking would clear it. A few seconds of staleness is fine because holding
// a slot re-checks Postgres. Fails open if Redis is slow or down.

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
