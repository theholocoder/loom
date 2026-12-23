import { useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { BROWSER_OVERLAY } from '../shared/browser';

let overlay: Window | undefined;

function overlayBody(): HTMLElement | undefined {
  if (overlay && !overlay.closed) return overlay.document.body;
  overlay = window.open('about:blank', BROWSER_OVERLAY) ?? undefined;
  if (!overlay) return undefined;
  const { document: page } = overlay;
  for (const style of document.querySelectorAll('style, link[rel="stylesheet"]')) {
    const copy = page.importNode(style, true);
    if (style instanceof HTMLLinkElement) (copy as HTMLLinkElement).href = style.href;
    page.head.append(copy);
  }
  const dress = () => {
    for (const { name, value } of document.documentElement.attributes) page.documentElement.setAttribute(name, value);
    page.documentElement.classList.add('browser-overlay');
  };
  dress();
  new MutationObserver(dress).observe(document.documentElement, { attributes: true });
  return page.body;
}

export function PageOverlay({ children }: { children: ReactNode }) {
  const [body] = useState(overlayBody);
  return body ? createPortal(children, body) : null;
}
