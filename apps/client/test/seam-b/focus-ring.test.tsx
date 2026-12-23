import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const renderer = join(__dirname, '../../src/renderer');

it('one rule draws the focus ring, for every control', () => {
  const rules = readdirSync(renderer)
    .filter((file) => file.endsWith('.css'))
    .flatMap((file) => readFileSync(join(renderer, file), 'utf8').split('\n'))
    .filter((line) => /:focus.*\{[^}]*outline: (?!none)/.test(line));
  expect(rules).toHaveLength(1);
  expect(rules[0]).toMatch(/^:focus-visible,/);
});
