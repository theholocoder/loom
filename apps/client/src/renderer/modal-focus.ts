import type { KeyboardEvent, MouseEvent } from 'react';

export function scrimKeepingFocus(onCancel: () => void) {
  return {
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (event.key === 'Escape') onCancel();
      if (event.key !== 'Tab') return;
      const stops = [...event.currentTarget.querySelectorAll<HTMLElement>('input:checked, button:not(:disabled)')];
      const at = stops.indexOf(document.activeElement as HTMLElement);
      const wrapTo = event.shiftKey ? (at <= 0 ? stops.at(-1) : undefined) : at === stops.length - 1 ? stops[0] : undefined;
      if (!wrapTo) return;
      event.preventDefault();
      wrapTo.focus();
    },
    onMouseDown: (event: MouseEvent<HTMLElement>) => {
      if (event.target === event.currentTarget) event.preventDefault();
    },
  };
}
