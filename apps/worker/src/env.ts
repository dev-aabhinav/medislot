import { z } from 'zod';

// The worker's settings, validated at startup like the API's (apps/api/src/config/env.ts).
const schema = z.object({
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  REDIS_URL: z.url({ protocol: /^rediss?$/ }),
  DEFAULT_TIMEZONE: z.string().default('Asia/Kolkata'),
  SLOT_HORIZON_DAYS: z.coerce.number().int().min(1).max(90).default(14),
  // Mailpit test inbox (docker-compose). Unset → emails are only printed.
  MAILPIT_URL: z.url({ protocol: /^https?$/ }).optional(),
  EMAIL_FROM: z.email().default('no-reply@medislot.example'),
  // Postgres connections for the worker's jobs. Small: jobs are few and short.
  WORKER_DB_POOL_MAX: z.coerce.number().int().min(1).max(50).default(5),
  // Redis command budget (M8). Upstash's free plan allows 500K commands a
  // month; an idle worker with the defaults below uses ~10 a second. The
  // production values (render.yaml) cut that down; see docs/DEPLOYMENT.md.
  // Seconds an idle worker waits on Redis before asking again.
  WORKER_DRAIN_DELAY: z.coerce.number().int().min(1).max(600).default(5),
  // Seconds between checks for jobs whose worker died mid-job.
  WORKER_STALLED_INTERVAL: z.coerce.number().int().min(5).max(3600).default(30),
  // Seconds between "expire old holds and offers" safety-net sweeps.
  SWEEP_EVERY: z.coerce.number().int().min(10).max(3600).default(60),
});

export type WorkerEnv = z.infer<typeof schema>;

export function loadWorkerEnv(source: NodeJS.ProcessEnv = process.env): WorkerEnv {
  const result = schema.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid worker configuration:\n${problems.join('\n')}`);
  }
  return result.data;
}
