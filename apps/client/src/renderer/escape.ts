import { PAGE_WINDOW_CLASS } from './PageWindow';

export function isFreeEscape(event: KeyboardEvent): boolean {
  if (event.key !== 'Escape' || event.defaultPrevented) return false;
  if (event.target instanceof Element && event.target.closest('.terminal-screen')) return false;
  return !isSessionCovered();
}

export function isTypedIn(event: KeyboardEvent): boolean {
  return event.target instanceof Element && !!event.target.closest('input, textarea, [contenteditable]');
}

export function isSessionCovered(): boolean {
  return !!document.querySelector(`[aria-modal="true"], .popover, .${PAGE_WINDOW_CLASS}`);
}
