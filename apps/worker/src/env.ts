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
