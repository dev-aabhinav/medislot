import type { Request, RequestHandler, Response } from 'express';
import type { Redis } from 'ioredis';
import { withTimeout } from '../lib/with-timeout.ts';

// Rate limiting: at most `limit` requests per `windowSeconds` for one key
// (a user, an IP address, an email being logged into).
//
// Clinic analogy: the guard at the door: "you've asked 20 times this minute,
// please wait". Protects the desk from one person (or a script) hogging it,
// and stops password guessing on the login form.
//
// Algorithm: SLIDING WINDOW LOG, in Redis, as one Lua script.
//   - Each allowed request adds its timestamp to a sorted set for the key.
//   - Timestamps older than the window are removed first.
//   - If the set already holds `limit` entries → refuse, and tell the client
//     when the oldest entry leaves the window (Retry-After).
// Why not a fixed window ("20 per calendar minute")? A client could send 20
// at 12:00:59 and 20 more at 12:01:00: 40 in two seconds. The sliding window
// always looks at the LAST 60 seconds. Memory is one entry per request, fine
// for small limits like ours.
//
// Why Lua? Redis runs a script ATOMICALLY: no other command runs in between,
// so two simultaneous requests can't both see "19" and both be let in (the
// same check-then-act race as double booking, solved the same way: make the
// check and the write one indivisible step). It also costs one round trip.
const SLIDING_WINDOW = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local member = ARGV[4]
redis.call('ZREMRANGEBYSCORE', key, 0, now - window)
local count = redis.call('ZCARD', key)
if count >= limit then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  return {0, count, tonumber(oldest[2]) + window - now}
end
redis.call('ZADD', key, now, member)
redis.call('PEXPIRE', key, window)
return {1, count + 1, 0}
`;

export type RateLimitRule = { limit: number; windowSeconds: number };

// The limits MediSlot uses. Generous for a person, tight for a script.
export type RateLimits = {
  loginPerIp: RateLimitRule;
  loginPerEmail: RateLimitRule;
  signupPerIp: RateLimitRule;
  bookingPerUser: RateLimitRule;
  labPerUser: RateLimitRule;
  demoReset: RateLimitRule;
};

export const DEFAULT_RATE_LIMITS: RateLimits = {
  // Password guessing from one address...
  loginPerIp: { limit: 20, windowSeconds: 15 * 60 },
  // ...or against one account from many addresses.
  loginPerEmail: { limit: 10, windowSeconds: 15 * 60 },
  signupPerIp: { limit: 10, windowSeconds: 60 * 60 },
  // Holds, confirms, cancels, reschedules, waitlist actions. A person needs a
  // handful; a bot hoarding slots needs hundreds. (The Concurrency Lab has
  // its own endpoint and budget, so it isn't blocked by this.)
  bookingPerUser: { limit: 30, windowSeconds: 60 },
  // Concurrency Lab runs (each one is up to 500 x 4 claims).
  labPerUser: { limit: 10, windowSeconds: 60 },
  // The demo's reset button: once per 10 minutes for the WHOLE site (M9).
  demoReset: { limit: 1, windowSeconds: 10 * 60 },
};

// For tests that aren't about rate limiting: limits nobody reaches.
export const NO_RATE_LIMITS: RateLimits = {
  loginPerIp: { limit: 1e9, windowSeconds: 1 },
  loginPerEmail: { limit: 1e9, windowSeconds: 1 },
  signupPerIp: { limit: 1e9, windowSeconds: 1 },
  bookingPerUser: { limit: 1e9, windowSeconds: 1 },
  labPerUser: { limit: 1e9, windowSeconds: 1 },
  demoReset: { limit: 1e9, windowSeconds: 1 },
};

export type RateLimiter = {
  // Returns whether the request may proceed; never throws.
  hit(
    key: string,
    rule: RateLimitRule,
  ): Promise<{ allowed: boolean; remaining: number; retryAfterMs: number }>;
};

export function createRateLimiter(
  redis: Redis,
  opts: { prefix?: string; timeoutMs?: number; log?: (line: string) => void } = {},
): RateLimiter {
  const prefix = opts.prefix ?? 'rl';
  const log = opts.log ?? ((m: string) => console.error(m));
  let seq = 0;
  return {
    async hit(key, rule) {
      const windowMs = rule.windowSeconds * 1000;
      try {
        const [allowed, count, retryAfterMs] = (await withTimeout(
          redis.eval(
            SLIDING_WINDOW,
            1,
            `${prefix}:${key}`,
            Date.now(),
            windowMs,
            rule.limit,
            // Unique member, so two requests in the same millisecond both count.
            `${Date.now()}-${process.pid}-${seq++}`,
          ),
          opts.timeoutMs ?? 200,
        )) as [number, number, number];
        return {
          allowed: allowed === 1,
          remaining: Math.max(0, rule.limit - count),
          retryAfterMs: Math.max(0, retryAfterMs),
        };
      } catch (err) {
        // FAIL OPEN: if Redis is down we let requests through rather than lock
        // every patient out. Trade-off: no brute-force protection during an
        // outage. (A bank would fail closed; see docs/adr/0018.)
        log(`[rate-limit] skipped: ${(err as Error).message}`);
        return { allowed: true, remaining: rule.limit, retryAfterMs: 0 };
      }
    },
  };
}

// Allows everything without touching Redis. Only for local load tests
// (RATE_LIMITS=off), so the measurements show the booking path itself.
export function createNoRateLimiter(): RateLimiter {
  return {
    async hit(_key, rule) {
      return { allowed: true, remaining: rule.limit, retryAfterMs: 0 };
    },
  };
}

// Express middleware: `keys` turns a request into one or more limiter keys;
// the request is refused if ANY of them is over its limit.
export function rateLimit(
  limiter: RateLimiter,
  name: string,
  rule: RateLimitRule,
  keyOf: (req: Request, res: Response) => string | null,
): RequestHandler {
  return async (req, res, next) => {
    const id = keyOf(req, res);
    if (!id) return next();
    const result = await limiter.hit(`${name}:${id}`, rule);
    res.setHeader('RateLimit-Limit', String(rule.limit));
    res.setHeader('RateLimit-Remaining', String(result.remaining));
    if (result.allowed) return next();
    // Retry-After is in whole seconds (rounded up, never 0).
    const seconds = Math.max(1, Math.ceil(result.retryAfterMs / 1000));
    res.setHeader('Retry-After', String(seconds));
    res.status(429).json({
      error: {
        code: 'RATE_LIMITED',
        message: `Too many requests. Try again in ${seconds} second${seconds === 1 ? '' : 's'}.`,
      },
    });
  };
}
