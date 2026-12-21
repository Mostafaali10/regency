import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    // The suites empty tables between cases, so they run against their own database: see
    // test/db-url.ts. The development database is never touched by a test run.
    globalSetup: ['./test/global-setup.ts'],
    setupFiles: ['./test/setup-env.ts'],
    // One database, one file at a time. The suites share `regency_test` and each one empties the
    // tables it owns; running them in parallel let one suite delete another's accounts mid-test,
    // which surfaced as a 401 in a file that had just signed in. Sequential costs a few seconds
    // and removes the whole class of failure.
    fileParallelism: false,
  },
});
