import { useEffect, useState, type ReactNode } from 'react';

export type CopyOutcome = 'copied' | 'failed';

export function useCopy(text: string): { outcome?: CopyOutcome; copy: () => void } {
  const [outcome, setOutcome] = useState<CopyOutcome>();
  useEffect(() => {
    if (!outcome) return;
    const timer = setTimeout(() => setOutcome(undefined), 1500);
    return () => clearTimeout(timer);
  }, [outcome]);
  const copy = () => {
    navigator.clipboard.writeText(text).then(
      () => setOutcome('copied'),
      () => setOutcome('failed'),
    );
  };
  return { outcome, copy };
}

export function CopyText({ text, what, children }: { text: string; what: string; children: ReactNode }) {
  const { outcome, copy } = useCopy(text);
  const said = outcome === 'copied' ? `Copied ${text}` : outcome === 'failed' ? `Couldn't copy ${text}` : `Copy ${what} ${text}`;
  return (
    <button type="button" className={outcome ? `copy-text ${outcome}` : 'copy-text'} title={said} aria-label={said} onClick={copy}>
      {children}
    </button>
  );
}
