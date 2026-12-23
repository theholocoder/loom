import type { KeyboardEvent, MouseEvent } from 'react';

const TABBABLE = 'a[href], button:not(:disabled), select:not(:disabled), textarea:not(:disabled), input:not(:disabled):not([type="radio"]):not([type="hidden"]), input[type="radio"]:checked:not(:disabled), [tabindex]:not([tabindex="-1"]):not(:disabled)';

export function scrimKeepingFocus(onCancel: () => void) {
  return {
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCancel();
      }
      if (event.key !== 'Tab') return;
      const stops = [...event.currentTarget.querySelectorAll<HTMLElement>(TABBABLE)];
      if (stops.length === 0) {
        event.preventDefault();
        return;
      }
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

export function isFocusLost(): boolean {
  return !document.activeElement || document.activeElement === document.body;
}

export function isUnderOverlay(): boolean {
  return !!document.querySelector('[aria-modal="true"], .popover');
}
