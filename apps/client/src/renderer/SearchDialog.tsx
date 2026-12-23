import type { LucideIcon } from 'lucide-react';
import { useEffect, useRef, type InputHTMLAttributes, type KeyboardEvent, type ReactNode } from 'react';
import { Scrim } from './page-cover';

export interface SearchDialogProps {
  label: string;
  className?: string;
  icon: LucideIcon;
  search: InputHTMLAttributes<HTMLInputElement>;
  onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
  onClose: () => void;
  children: ReactNode;
}

export function SearchDialog({ label, className, icon: Icon, search, onKeyDown, onClose, children }: SearchDialogProps) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  return (
    <Scrim className="scrim palette-scrim" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div
        className={className ? `popover palette ${className}` : 'popover palette'}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            onClose();
          } else onKeyDown?.(event);
        }}
      >
        <div className="palette-in">
          <Icon className="sm" />
          <input ref={input} {...search} />
          <kbd>Esc</kbd>
        </div>
        {children}
      </div>
    </Scrim>
  );
}
