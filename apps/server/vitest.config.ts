import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    fileParallelism: false,
    testTimeout: 20000,
    hookTimeout: 30000,
    env: {
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgres://postgres@127.0.0.1:5432/mise_test',
      MISE_SECRET_KEY: 'test-secret-key-test-secret-key-123456',
      DISABLE_JOBS: '1',
      DATA_DIR: '/tmp/mise-test-data',
    },
  },
});
