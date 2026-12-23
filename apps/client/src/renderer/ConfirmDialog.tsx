import { useEffect, useRef, type ReactNode } from 'react';
import { ErrorAlert } from './action';
import { Scrim } from './page-cover';

export function ConfirmDialog({
  id,
  icon,
  title,
  text,
  error,
  cancelLabel = 'Cancel',
  focusCancel = true,
  onCancel,
  children,
}: {
  id: string;
  icon: ReactNode;
  title: ReactNode;
  text: ReactNode;
  error?: string;
  cancelLabel?: string;
  focusCancel?: boolean;
  onCancel: () => void;
  children: ReactNode;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (focusCancel) cancel.current?.focus();
  }, [focusCancel]);
  return (
    <Scrim
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        onCancel();
      }}
    >
      <div className="card modal" role="alertdialog" aria-modal="true" aria-labelledby={`${id}-title`} aria-describedby={`${id}-text`}>
        <div className="card-head">
          {icon}
          <h3 id={`${id}-title`}>{title}</h3>
        </div>
        <p id={`${id}-text`}>{text}</p>
        <ErrorAlert error={error} />
        <div className="row modal-actions">
          <button ref={cancel} type="button" onClick={onCancel}>
            {cancelLabel}
          </button>
          {children}
        </div>
      </div>
    </Scrim>
  );
}
