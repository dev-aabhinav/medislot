import { defineConfig } from 'vitest/config';

// One `npm test` from the root runs every workspace's tests.
// Each project keeps its own settings in its own folder.
export default defineConfig({
  test: {
    projects: ['apps/api', 'apps/worker', 'apps/web', 'packages/shared'],
  },
});
