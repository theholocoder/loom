import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { SEAM_A_TEST_TIMEOUT_MS, SEAM_B_TEST_TIMEOUT_MS } from './test/timeouts';

export default defineConfig({
  test: {
    maxWorkers: process.env.CI ? undefined : '25%',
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
        test: {
          name: 'forge-contract',
          include: ['test/forge-contract/**/*.test.ts'],
          environment: 'node',
          testTimeout: 60000,
        },
      },
      {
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
          globalSetup: ['test/claude-code-contract/session-slots.ts'],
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
          testTimeout: SEAM_B_TEST_TIMEOUT_MS,
        },
      },
    ],
  },
});
