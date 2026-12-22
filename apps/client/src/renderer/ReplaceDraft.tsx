import { Pencil } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { ConfirmDialog } from './ConfirmDialog';

interface Replacement {
  by: string;
  replace: () => void;
  keep?: () => void;
  returnFocus: Element | null;
}

export function useReplaceDraft(): { ask: (by: string, replace: () => void, keep?: () => void) => void; dialog: ReactNode } {
  const [asking, setAsking] = useState<Replacement>();
  const dialog = asking && (
    <ConfirmDialog
      id="replace-draft"
      icon={<Pencil className="sm" />}
      title="Replace your unsent prompt?"
      text={`The New Session form holds a prompt you haven't sent. ${asking.by} replaces it, with its files.`}
      onCancel={() => {
        setAsking(undefined);
        if (asking.returnFocus instanceof HTMLElement) asking.returnFocus.focus();
        asking.keep?.();
      }}
    >
      <button
        type="button"
        className="primary"
        onClick={() => {
          setAsking(undefined);
          asking.replace();
        }}
      >
        Replace
      </button>
    </ConfirmDialog>
  );
  return { ask: (by, replace, keep) => setAsking({ by, replace, keep, returnFocus: document.activeElement }), dialog };
}
