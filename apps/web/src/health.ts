import { readinessResponseSchema } from '@medislot/shared';
import type { ReadinessResponse } from '@medislot/shared';

// Plain functions (no React) so they can be unit-tested without a browser.

export async function fetchReadiness(): Promise<ReadinessResponse> {
  const res = await fetch('/api/health/ready');
  // A 503 still carries a valid body saying WHICH dependency is down, so we
  // parse the body for both 200 and 503. parse() throws if the shape is wrong.
  return readinessResponseSchema.parse(await res.json());
}

export function describeReadiness(r: ReadinessResponse): string {
  if (r.status === 'ok') return 'All systems running';
  const down = Object.entries(r.checks)
    .filter(([, status]) => status === 'down')
    .map(([name]) => name);
  return `Unavailable: ${down.join(', ')}`;
}
