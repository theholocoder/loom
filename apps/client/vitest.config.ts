import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

const SEAM_A_TEST_TIMEOUT_MS = process.platform === 'win32' ? 30_000 : 15_000;

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'seam-a',
          include: ['test/seam-a/**/*.test.ts'],
          environment: 'node',
          testTimeout: SEAM_A_TEST_TIMEOUT_MS,
        },
      },
      {
        // Opt-in: skipped unless LOOM_FORGE_CONTRACT=1 (see the README).
        test: {
          name: 'forge-contract',
          include: ['test/forge-contract/**/*.test.ts'],
          environment: 'node',
          testTimeout: 60000,
        },
      },
      {
        // Opt-in: skipped unless LOOM_OPENCODE_CONTRACT=1 (see the README).
        test: {
          name: 'opencode-contract',
          include: ['test/opencode-contract/**/*.test.ts'],
          environment: 'node',
          testTimeout: 240000,
        },
      },
      {
        test: {
          name: 'claude-code-contract',
          include: ['test/claude-code-contract/**/*.test.ts'],
          environment: 'node',
          testTimeout: 240000,
        },
      },
      {
        plugins: [react()],
        test: {
          name: 'seam-b',
          include: ['test/seam-b/**/*.test.tsx'],
          environment: 'jsdom',
          setupFiles: ['test/seam-b/setup.ts'],
        },
      },
    ],
  },
});
