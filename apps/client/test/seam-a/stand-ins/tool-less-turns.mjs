import { writeFileSync } from 'node:fs';

export function nextToolLessTurn(scriptPath, turns = []) {
  for (let at = 0; ; at++) {
    try {
      writeFileSync(`${scriptPath}.tool-less-${at}`, '', { flag: 'wx' });
    } catch (error) {
      if (error.code === 'EEXIST') continue;
      throw error;
    }
    return turns[at] ?? { chunks: [] };
  }
}
