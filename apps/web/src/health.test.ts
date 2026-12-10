import { describe, expect, it } from 'vitest';
import { describeReadiness } from './health.ts';

describe('describeReadiness', () => {
  it('says all is well when status is ok', () => {
    expect(describeReadiness({ status: 'ok', checks: { database: 'up', redis: 'up' } })).toBe(
      'All systems running',
    );
  });

  it('lists every dependency that is down', () => {
    expect(
      describeReadiness({ status: 'degraded', checks: { database: 'down', redis: 'down' } }),
    ).toBe('Unavailable: database, redis');
  });
});
