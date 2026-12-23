import { useLayoutEffect, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { BROWSER_OVERLAY } from '../shared/browser';
import { useApi } from './api';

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

export function PageOverlay({ host, children }: { host: RefObject<HTMLDivElement | null>; children: ReactNode }) {
  const api = useApi();
  const [body] = useState(overlayBody);
  useLayoutEffect(() => {
    let frame = 0;
    let placed = '';
    const place = (params: { rect?: { x: number; y: number; width: number; height: number }; visible: boolean }) => void api.invoke('browser.overlay', params).catch((error: unknown) => console.warn('could not place what is over the page:', error));
    const follow = () => {
      frame = requestAnimationFrame(follow);
      if (!host.current) return;
      const { x, y, width, height } = host.current.getBoundingClientRect();
      const at = `${x} ${y} ${width} ${height} ${window.devicePixelRatio}`;
      if (at === placed) return;
      placed = at;
      place({ rect: { x, y, width, height }, visible: width > 0 && height > 0 });
    };
    follow();
    return () => {
      cancelAnimationFrame(frame);
      place({ visible: false });
    };
  }, [api, host]);
  return body ? createPortal(children, body) : null;
}
