import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { migrations } from '../../src/main/storage/migrations';

// A migration's version is its position, and a database records only how many
// have run: a shipped migration edited, moved, or with another inserted before
// it, is silently skipped or run twice by a database that has it. Every
// migration is frozen here by a hash of its source text at its position, so
// nothing merges to `main` unfrozen; appending a new migration requires
// appending its hash here too (the test failure prints the line to add).
//
// The text is the function's as the test runner compiles it. A toolchain update
// that changes how it prints functions changes every hash at once, with no
// migration touched: then, and only then, freeze them again from `main`.
const shipped = [
  'd5772dfdf44ebacc', // 1
  '8b944cd54fbe1b27', // 2
  '1c4256bac1f817d9', // 3
  'c1de1b5287ea03c7', // 4
  '6ae02a9f8d1097c7', // 5
  '22d684409fb31f8b', // 6
  '4d3ce26cd1584b42', // 7
  '393d7efba07d089c', // 8
  'b10dc9fba706ff73', // 9
  '6a44359bde237b34', // 10
  '162f01d49928ab7e', // 11
  'dc1e81665aabd897', // 12
  '7b2d3e66ec16e6a8', // 13
  'f19d85e6cf467823', // 14
  '2406678bbaca2fb7', // 15
  '376c44730959ff4d', // 16
  'd611401cece25ec9', // 17
  '95e64efa2c108fe0', // 18
  '113e7db7a8edc5f7', // 19
  'ee1c86b5ad58e6c5', // 20
  '374a555c6583f738', // 21
  'da7c39ff09d679c1', // 22
  'de7ffa6ddb7211ef', // 23
  '2c2959aaf01b3111', // 24
  '04f62abdc933bfe1', // 25
  'da4d3ba3ca907a25', // 26
  '083fc7a28742e8bf', // 27
  '7df9dc179ad93b32', // 28
  'af33d42ac9d9defd', // 29
  '2efde2803f6de980', // 30
  '5d5801e48312393d', // 31
  '916b796e642442b7', // 32
  'd622260ee9aa5db9', // 33
  'a25302655ede27ea', // 34
  '2ade2e55587f12e0', // 35
  '369dd8f2cc68f74e', // 36
  '922adafe186d38a1', // 37
  '489c2924db7597c7', // 38
  '2d58af73e5995356', // 39
  'f29baae0cadc7d9e', // 40
  'bcadfe80fd095d50', // 41
  '2c3e3b88334a6573', // 42
  '2e5e4c664d54cf17', // 43
  '2e8e77a643f49cc2', // 44
  '4d079ef3355a5c83', // 45
  '4f561b4bac88b201', // 46
  '0e475f348edab5c5', // 47
];

const hash = (migration: (typeof migrations)[number]) =>
  createHash('sha256').update(migration.toString().replaceAll('\r\n', '\n')).digest('hex').slice(0, 16);

describe('the shipped migrations', () => {
  it('are unchanged, each at its position, with none left unfrozen', () => {
    const now = migrations.map(hash);

    expect(now.length).toBeGreaterThanOrEqual(shipped.length);
    shipped.forEach((frozen, i) => expect(now[i], `migration ${i + 1} was edited, moved, or has one inserted before it`).toBe(frozen));

    const unfrozen = now.slice(shipped.length).map((h, i) => `  '${h}', // ${shipped.length + i + 1}`);
    expect(
      unfrozen,
      `Unfrozen migration(s) — append to \`shipped\` in apps/client/test/seam-a/migrations.test.ts:\n${unfrozen.join('\n')}`,
    ).toEqual([]);
  });
});
