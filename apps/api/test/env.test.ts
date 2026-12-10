import { describe, expect, it } from 'vitest';
import { loadEnv } from '../src/config/env.ts';

const valid = {
  DATABASE_URL: 'postgres://u:p@localhost:5432/db',
  REDIS_URL: 'redis://localhost:6379',
};

describe('loadEnv', () => {
  it('applies defaults when optional values are missing', () => {
    const env = loadEnv(valid);
    expect(env.apiPort).toBe(4000);
    expect(env.nodeEnv).toBe('development');
    expect(env.defaultTimezone).toBe('Asia/Kolkata');
  });

  it("uses the platform's PORT when API_PORT is not set (Render)", () => {
    expect(loadEnv({ ...valid, PORT: '10000' }).apiPort).toBe(10000);
    expect(loadEnv({ ...valid, PORT: '10000', API_PORT: '4000' }).apiPort).toBe(4000);
  });

  it('turns the port string into a number', () => {
    expect(loadEnv({ ...valid, API_PORT: '8080' }).apiPort).toBe(8080);
  });

  it.each(['abc', '0', '70000', '3.5'])('rejects invalid port %s', (port) => {
    expect(() => loadEnv({ ...valid, API_PORT: port })).toThrow(/API_PORT/);
  });

  it('rejects a missing DATABASE_URL and names it in the error', () => {
    expect(() => loadEnv({ REDIS_URL: valid.REDIS_URL })).toThrow(/DATABASE_URL/);
  });

  it('rejects a database URL with the wrong protocol', () => {
    expect(() => loadEnv({ ...valid, DATABASE_URL: 'mysql://localhost/db' })).toThrow(
      /DATABASE_URL/,
    );
  });

  it('rate limits are on by default, can be turned off locally, never in production', () => {
    expect(loadEnv(valid).rateLimits).toBe(true);
    expect(loadEnv({ ...valid, RATE_LIMITS: 'off' }).rateLimits).toBe(false);
    expect(() => loadEnv({ ...valid, NODE_ENV: 'production', RATE_LIMITS: 'off' })).toThrow(
      /RATE_LIMITS/,
    );
  });
});
