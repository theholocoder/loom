import type { KeyboardEvent, MouseEvent } from 'react';

const TABBABLE = 'a[href], button:not(:disabled), select:not(:disabled), textarea:not(:disabled), input:not(:disabled):not([type="radio"]):not([type="hidden"]), input[type="radio"]:checked, [tabindex]:not([tabindex="-1"])';

export function scrimKeepingFocus(onCancel: () => void) {
  return {
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCancel();
      }
      if (event.key !== 'Tab') return;
      const stops = [...event.currentTarget.querySelectorAll<HTMLElement>(TABBABLE)];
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
