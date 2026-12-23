import { isUnderOverlay } from './modal-focus';
import { PAGE_WINDOW_CLASS } from './PageWindow';

export function isFreeEscape(event: KeyboardEvent): boolean {
  if (event.key !== 'Escape' || event.defaultPrevented) return false;
  if (event.target instanceof Element && event.target.closest('.terminal-screen')) return false;
  return !isSessionCovered();
}

export function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || target.matches('input, textarea, select, [contenteditable="true"]'));
}

export function isSessionCovered(): boolean {
  return isUnderOverlay() || !!document.querySelector(`.${PAGE_WINDOW_CLASS}`);
}
