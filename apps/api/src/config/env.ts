import { strategySchema } from '@medislot/shared';
import type { StrategyName } from '@medislot/shared';
import { z } from 'zod';

// Every setting the API reads from the environment is declared here, in one
// place. The app reads `env.apiPort`, never `process.env.API_PORT` directly,
// so a typo is a compile error instead of a silent `undefined`.

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    // Environment variables are always strings. z.coerce turns "4000" into 4000,
    // and the checks after it reject "abc", "-1" or "99999".
    // Hosting platforms (Render) say which port to use in PORT; API_PORT wins if both are set.
    API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    REDIS_URL: z.url({ protocol: /^rediss?$/ }),
    DEFAULT_TIMEZONE: z.string().default('Asia/Kolkata'),
    // How many days ahead slots are generated (the daily job in M4 keeps it topped up).
    SLOT_HORIZON_DAYS: z.coerce.number().int().min(1).max(90).default(14),
    // Which double-booking strategy the booking API uses (see docs/CONCURRENCY.md).
    BOOKING_STRATEGY: strategySchema.default('optimistic'),
    // Proxies in front of the API (hosting load balancer). 0 locally.
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
    // Kill switch: 'off' sends every availability read to Postgres (also the
    // "before" side of the cache benchmark).
    AVAILABILITY_CACHE: z.enum(['on', 'off']).default('on'),
    // Seconds an availability answer may be served from Redis.
    AVAILABILITY_CACHE_TTL: z.coerce.number().int().min(1).max(3600).default(30),
    // Seconds a doctor-search answer may be reused (M7). 0 = no search cache.
    SEARCH_CACHE_TTL: z.coerce.number().int().min(0).max(300).default(5),
    // Postgres connections this API process keeps open (pg.Pool max). Managed
    // databases cap total connections, so this is a setting, not a constant.
    DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
    // 'off' disables every rate limit. Only for local load tests (k6 logs in
    // hundreds of load-test patients from one address); refused in production.
    RATE_LIMITS: z.enum(['on', 'off']).default('on'),
    // 'on' shows the public demo's "Reset demo data" button (M9). It wipes
    // the database, so it is off unless a deployment turns it on (render.yaml).
    DEMO_RESET_BUTTON: z.enum(['on', 'off']).default('off'),
  })
  .refine((e) => !(e.NODE_ENV === 'production' && e.RATE_LIMITS === 'off'), {
    message: 'Rate limits cannot be turned off in production',
    path: ['RATE_LIMITS'],
  });

export type Env = {
  nodeEnv: 'development' | 'test' | 'production';
  apiPort: number;
  databaseUrl: string;
  redisUrl: string;
  defaultTimezone: string;
  slotHorizonDays: number;
  bookingStrategy: StrategyName;
  trustProxyHops: number;
  availabilityCache: boolean;
  availabilityCacheTtl: number;
  rateLimits: boolean;
  dbPoolMax: number;
  searchCacheTtl: number;
  demoResetButton: boolean;
};

// `source` defaults to the real process.env, but tests pass a plain object so
// they never depend on (or change) the machine's real environment.
export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const result = envSchema.safeParse({ ...source, API_PORT: source.API_PORT ?? source.PORT });
  if (!result.success) {
    // Fail fast at startup with a readable list, instead of crashing later
    // on the first request that happens to need the missing value.
    const problems = result.error.issues
      .map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${problems}`);
  }
  const e = result.data;
  return {
    nodeEnv: e.NODE_ENV,
    apiPort: e.API_PORT,
    databaseUrl: e.DATABASE_URL,
    redisUrl: e.REDIS_URL,
    defaultTimezone: e.DEFAULT_TIMEZONE,
    slotHorizonDays: e.SLOT_HORIZON_DAYS,
    bookingStrategy: e.BOOKING_STRATEGY,
    trustProxyHops: e.TRUST_PROXY_HOPS,
    availabilityCache: e.AVAILABILITY_CACHE === 'on',
    availabilityCacheTtl: e.AVAILABILITY_CACHE_TTL,
    rateLimits: e.RATE_LIMITS === 'on',
    dbPoolMax: e.DB_POOL_MAX,
    searchCacheTtl: e.SEARCH_CACHE_TTL,
    demoResetButton: e.DEMO_RESET_BUTTON === 'on',
  };
}
