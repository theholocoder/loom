import { writeFileSync } from 'node:fs';

/** The next of `turns`, each claimed by a file only one process can create, as checks run at once. */
export function nextHighlightTurn(scriptPath, turns = []) {
  for (let at = 0; ; at++) {
    try {
      writeFileSync(`${scriptPath}.highlight-${at}`, '', { flag: 'wx' });
    } catch (error) {
      if (error.code === 'EEXIST') continue;
      throw error;
    }
    return turns[at] ?? { chunks: ['{"add":[],"resolve":[]}'] };
  }
}
