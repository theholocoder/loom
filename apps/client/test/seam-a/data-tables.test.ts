import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

function tsxFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return tsxFiles(path);
    return entry.name.endsWith('.tsx') ? [path] : [];
  });
}

describe('data tables', () => {
  it('scroll inside their card', () => {
    const bare: string[] = [];
    for (const file of tsxFiles('src/renderer')) {
      const text = readFileSync(file, 'utf8');
      for (const match of text.matchAll(/<table\b[^>]*className="data"[^>]*>/g)) {
        const before = text.slice(Math.max(0, match.index! - 200), match.index);
        const line = text.slice(0, match.index).split('\n').length;
        if (!/<div className="table-scroll">\s*$/.test(before)) bare.push(`${file}:${line}`);
      }
    }
    expect(bare, 'Wrap it in <div className="table-scroll"> so the table scrolls inside its card, as the Environments table does.').toEqual([]);
  });
});
