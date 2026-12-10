import { defineProject } from 'vitest/config';

export default defineProject({
  test: {
    name: 'api',
    include: ['test/**/*.test.ts'],
    // Integration tests talk to real Postgres/Redis; give them room on slow CI.
    testTimeout: 10_000,
  },
});
