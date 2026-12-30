import { configDefaults, defineConfig } from 'vitest/config';

/**
 * Coverage is gated per file and per dimension, the same way every other package in this
 * repository gates it — see `tools/coverage-per-file.mjs` for why a package-mean threshold is not
 * the rule. A new file has no baseline entry, so its floor is 95 on statements, branches,
 * functions and lines from the day it lands.
 */
export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, 'dist/**'],
    coverage: {
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.d.ts', 'src/**/__tests__/**'],
      thresholds: {
        statements: 95,
        branches: 95,
        functions: 95,
        lines: 95,
      },
    },
  },
});
