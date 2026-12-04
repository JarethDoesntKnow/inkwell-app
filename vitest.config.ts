import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    include: ['desktop/test/**/*.test.ts', 'packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.ts', 'apps/*/src/**/*.test.ts'],
    environment: 'node',
    setupFiles: ['packages/shared/test/setup.ts'],
    testTimeout: 30000,
  },
});
