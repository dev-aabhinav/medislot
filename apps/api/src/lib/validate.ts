import type { z } from 'zod';
import { HttpError } from './errors.ts';

// Checks untrusted input (a request body) against a Zod schema. On failure it
// throws a 400 listing every problem, e.g. [{ path: 'password', message: '...' }],
// which the frontend can show next to the right form field.
export function parseInput<S extends z.ZodType>(schema: S, input: unknown): z.infer<S> {
  const result = schema.safeParse(input);
  if (!result.success) {
    const details = result.error.issues.map((i) => ({
      path: i.path.join('.'),
      message: i.message,
    }));
    throw new HttpError(400, 'VALIDATION_FAILED', 'Request data is invalid', details);
  }
  return result.data;
}
