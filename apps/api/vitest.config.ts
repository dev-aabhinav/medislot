import { defineProject } from 'vitest/config';

export default defineProject({
  test: {
    name: 'api',
    include: ['test/**/*.test.ts'],
    globalSetup: ['test/global-setup.ts'],
    // Test files share one test database and empty it before each test, so
    // they must run one file at a time.
    fileParallelism: false,
    // Integration tests talk to real Postgres/Redis; give them room on slow CI.
    testTimeout: 10_000,
  },
});
