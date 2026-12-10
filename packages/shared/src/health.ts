import { z } from 'zod';

// The shape of GET /api/health/ready, defined ONCE and used by both sides:
// - the API uses the TypeScript type so it cannot send a wrong shape,
// - the web app uses the schema to check what actually arrived at runtime.
// If someone renames a field, both sides fail to compile instead of the
// frontend silently showing "undefined".

export const dependencyStatusSchema = z.enum(['up', 'down']);

export const readinessResponseSchema = z.object({
  status: z.enum(['ok', 'degraded']),
  checks: z.object({
    database: dependencyStatusSchema,
    redis: dependencyStatusSchema,
  }),
});

// z.infer turns the runtime schema into a compile-time type, so the two
// can never drift apart.
export type DependencyStatus = z.infer<typeof dependencyStatusSchema>;
export type ReadinessResponse = z.infer<typeof readinessResponseSchema>;
