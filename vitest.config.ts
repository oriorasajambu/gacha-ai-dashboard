import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx'],
    // DuckDB writes Parquet in some tests; a cold start of its native module can take a while.
    testTimeout: 30_000,
  },
});
