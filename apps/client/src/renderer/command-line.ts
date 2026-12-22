import { useState } from 'react';

export function shellQuoted(path: string, { powerShell }: { powerShell: boolean }): string {
  if (powerShell) return /^[\w.][\w./\\:-]*$/.test(path) ? path : `'${path.replaceAll("'", "''")}'`;
  return /^[\w./@%+:,=-]+$/.test(path) ? path : `'${path.replaceAll("'", `'\\''`)}'`;
}

export interface CommandHistory {
  recall(step: 'older' | 'newer', draft: string): string | undefined;
  leave(): void;
}

export function useCommandHistory(commands: readonly string[]): CommandHistory {
  const [recalled, setRecalled] = useState<{ at: number; typed: string }>();
  return {
    recall(step, draft) {
      const at = (recalled?.at ?? commands.length) + (step === 'older' ? -1 : 1);
      if (at < 0 || at > commands.length || (!recalled && step === 'newer')) return undefined;
      const typed = recalled?.typed ?? draft;
      setRecalled(at === commands.length ? undefined : { at, typed });
      return commands[at] ?? typed;
    },
    leave: () => setRecalled(undefined),
  };
}
