import { describe, expect, it } from 'vitest';
import { readinessResponseSchema } from './health.ts';

describe('readinessResponseSchema', () => {
  it('accepts a well-formed response', () => {
    const body = { status: 'ok', checks: { database: 'up', redis: 'up' } };
    expect(readinessResponseSchema.parse(body)).toEqual(body);
  });

  it('rejects an unknown status value', () => {
    const body = { status: 'fine', checks: { database: 'up', redis: 'up' } };
    expect(readinessResponseSchema.safeParse(body).success).toBe(false);
  });

  it('rejects a missing dependency check', () => {
    const body = { status: 'ok', checks: { database: 'up' } };
    expect(readinessResponseSchema.safeParse(body).success).toBe(false);
  });
});
