import type { z } from 'zod';

// Turns a Zod validation failure into { fieldName: 'first message' } for the
// form to show under each input. The SAME schema the API uses (from
// @medislot/shared) checks the form first, so the user sees the problem
// instantly; the API still checks again, because a browser can be bypassed.
export function fieldErrors(error: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.join('.') || '_form';
    out[key] ??= issue.message;
  }
  return out;
}

// Validates `value`; returns the parsed data, or the field errors.
export function validate<S extends z.ZodType>(
  schema: S,
  value: unknown,
): { ok: true; data: z.infer<S> } | { ok: false; errors: Record<string, string> } {
  const result = schema.safeParse(value);
  return result.success
    ? { ok: true, data: result.data }
    : { ok: false, errors: fieldErrors(result.error) };
}
