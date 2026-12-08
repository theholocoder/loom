import { writeFileSync } from 'node:fs';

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
