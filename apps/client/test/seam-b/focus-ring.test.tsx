import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const renderer = join(__dirname, '../../src/renderer');

const lines = readdirSync(renderer)
  .filter((file) => file.endsWith('.css'))
  .flatMap((file) => readFileSync(join(renderer, file), 'utf8').split('\n'));

it('one rule draws the focus ring, for every control', () => {
  const rules = lines.filter((line) => /:focus.*\{[^}]*outline: (?!none)/.test(line));
  expect(rules).toHaveLength(1);
  expect(rules[0]).toMatch(/^:focus-visible,/);
});

it('a rule that unsets a control’s whole style weighs less than the ring’s', () => {
  const resets = lines.filter((line) => /\ball: unset/.test(line)).map((line) => line.split(' {')[0]);
  expect(resets.filter((selector) => !/^\w+(:where\([^)]*\))?$/.test(selector!))).toEqual([]);
});
