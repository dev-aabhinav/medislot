import { defineProject } from 'vitest/config';

export default defineProject({
  test: {
    name: 'worker',
    include: ['test/**/*.test.ts'],
    globalSetup: ['test/global-setup.ts'],
    // Files share one test database; run them one at a time like the API's.
    fileParallelism: false,
    // Retry/crash tests wait for real backoff delays and lock timeouts.
    testTimeout: 20_000,
  },
});
