import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';
import processBoundaries from './lint/process-boundaries.mjs';
import tableScroll from './lint/table-scroll.mjs';

const lintFolder = new URL('./lint/', import.meta.url);
const rulesHash = createHash('sha1');
for (const file of readdirSync(lintFolder).sort()) rulesHash.update(readFileSync(new URL(file, lintFolder)));

const loom = { meta: { name: 'loom', version: rulesHash.digest('hex') }, rules: { 'process-boundaries': processBoundaries, 'table-scroll': tableScroll } };

export default defineConfig([
  globalIgnores(['**/out/', '**/dist/', '**/test-results/', '**/playwright-report/', 'bridge/']),
  {
    files: ['**/*.{ts,tsx,mts,mjs,js}'],
    languageOptions: { parser: tseslint.parser },
    linterOptions: { reportUnusedDisableDirectives: 'off' },
  },
  {
    files: ['apps/client/src/**/*.{ts,tsx}'],
    plugins: { loom },
    rules: { 'loom/process-boundaries': 'error' },
  },
  {
    files: ['apps/client/src/renderer/**/*.tsx'],
    rules: { 'loom/table-scroll': 'error' },
  },
  {
    files: ['apps/client/test/seam-a/**/*.{ts,tsx}', 'apps/client/test/seam-b/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "NewExpression[callee.name='Promise'] CallExpression[callee.name='setTimeout']",
          message: 'A test waiting on real time fails on a loaded machine and passes on a broken one: wait for the event (waitFor), or advance the ManualClock.',
        },
        ...['WhileStatement', 'DoWhileStatement', 'ForStatement'].map((loop) => ({
          selector: `${loop}:has(CallExpression[callee.object.name='Date'][callee.property.name='now'])`,
          message: 'A test polling against a Date.now() deadline fails on a loaded machine: wait for the event (waitFor), or advance the ManualClock.',
        })),
      ],
    },
  },
]);
