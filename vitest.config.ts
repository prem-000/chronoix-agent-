import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // Autonomous repository tasks create an isolated Python environment and
    // may need package installation on a cold Windows runner.
    testTimeout: 180_000,
    poolOptions: {
      forks: {
        minForks: 1,
        maxForks: 2,
      },
    },
  },
});
