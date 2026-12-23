export const PAGE_SCHEME = 'loom-html';
export const PAGE_SANDBOX = 'allow-scripts';
export const PAGE_SOURCE_NAME = 'page.html';
export const MAX_PAGE_HEIGHT = 10_000;
const SCROLLING_PAGE_HEIGHT = 600;
const MAX_GROWTHS_WITH_FRAME = 10;

export interface PageAddress {
  sessionId: number;
  itemId: number;
  key: string;
}

export function pageUrl({ sessionId, itemId, key }: PageAddress): string {
  return `${PAGE_SCHEME}://session-${sessionId}-item-${itemId}-${key}/`;
}

export function pageAddress(url: string): PageAddress | undefined {
  const match = new RegExp(`^${PAGE_SCHEME}://session-(\\d+)-item-(\\d+)-([a-z0-9]+)/`).exec(url);
  return match ? { sessionId: Number(match[1]), itemId: Number(match[2]), key: match[3]! } : undefined;
}

export type PageReport = { loom: 'ready' } | { loom: 'height'; height: number } | { loom: 'link'; url: string } | { loom: 'key'; key: string; code: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean };

export function readPageReport(data: unknown): PageReport | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const report = data as Record<string, unknown>;
  if (report.loom === 'ready') return { loom: 'ready' };
  if (report.loom === 'height' && typeof report.height === 'number' && Number.isFinite(report.height)) return { loom: 'height', height: report.height };
  if (report.loom === 'link' && typeof report.url === 'string') return { loom: 'link', url: report.url };
  if (report.loom === 'key' && typeof report.key === 'string' && typeof report.code === 'string') {
    const { key, code } = report as { key: string; code: string };
    return { loom: 'key', key, code, ctrlKey: report.ctrlKey === true, metaKey: report.metaKey === true, shiftKey: report.shiftKey === true, altKey: report.altKey === true };
  }
  return undefined;
}

const BASE_STYLE = `
html { background: var(--bg); color: var(--text); font: 14px/1.5 var(--font, system-ui, sans-serif); }
body { margin: 0; }
:where(body > :nth-child(1 of :not(script, style))) { margin-top: 0; }
:where(body > :nth-last-child(1 of :not(script, style))) { margin-bottom: 0; }
a { color: var(--accent); }
code, pre, kbd, samp { font-family: var(--mono, ui-monospace, monospace); }
img { max-width: 100%; }
`;

const FRAME_SCRIPT = `(() => {
  const send = (report) => parent.postMessage(report, '*');
  const theme = document.createElement('style');
  theme.textContent = window.name;
  window.name = '';
  document.currentScript.replaceWith(theme);
  addEventListener('message', (event) => {
    if (event.source === parent && event.data && typeof event.data.loomTheme === 'string') theme.textContent = event.data.loomTheme;
  });
  const contentHeight = () => {
    const root = document.documentElement;
    const own = Math.ceil(root.getBoundingClientRect().height);
    return root.scrollHeight > root.clientHeight ? Math.max(own, root.scrollHeight) : own;
  };
  let sent;
  let scrolls = false;
  let growthsWithFrame = 0;
  let frameWidth = innerWidth;
  const report = (height) => {
    sent = height;
    const tooHigh = height > ${MAX_PAGE_HEIGHT};
    scrolls ||= height > ${SCROLLING_PAGE_HEIGHT} && growthsWithFrame > (tooHigh ? 0 : ${MAX_GROWTHS_WITH_FRAME});
    send({ loom: 'height', height: scrolls || tooHigh ? Math.min(height, ${SCROLLING_PAGE_HEIGHT}) : height });
  };
  const measure = () => {
    const height = contentHeight();
    if (height === sent) return;
    growthsWithFrame = 0;
    report(height);
  };
  const sizes = new ResizeObserver(measure);
  sizes.observe(document.documentElement);
  addEventListener('DOMContentLoaded', () => {
    if (document.body) sizes.observe(document.body);
    measure();
  });
  addEventListener('load', measure);
  addEventListener('resize', () => {
    const height = contentHeight();
    const sameWidth = innerWidth === frameWidth;
    frameWidth = innerWidth;
    growthsWithFrame = sameWidth && !scrolls && height > sent ? growthsWithFrame + 1 : 0;
    if (sameWidth && height >= sent) scrolls = false;
    report(height);
  });
  const href = (node) => /^(a|area)$/.test(node.localName) ? node.getAttribute('href') ?? node.getAttribute('xlink:href') : null;
  const linkOf = (event) => event.composedPath().find((node) => href(node) !== null && !href(node).trim().startsWith('#'));
  const keepInPlace = (event) => linkOf(event)?.setAttribute('target', '_blank');
  const follow = (event) => {
    const link = linkOf(event);
    if (!link || event.defaultPrevented || event.button > 1) return;
    const to = href(link).trim();
    event.preventDefault();
    send({ loom: 'link', url: URL.parse(to, document.baseURI)?.href ?? to });
  };
  for (const type of ['click', 'auxclick']) {
    addEventListener(type, keepInPlace, true);
    addEventListener(type, follow);
  }
  addEventListener('keydown', (event) => {
    if (event.defaultPrevented || event.isComposing || !(event.ctrlKey || event.metaKey || event.key === 'Escape')) return;
    const { key, code, ctrlKey, metaKey, shiftKey, altKey } = event;
    send({ loom: 'key', key, code, ctrlKey, metaKey, shiftKey, altKey });
  });
  send({ loom: 'ready' });
})();`;

export function pageDocument(html: string): string {
  return `<!doctype html><meta charset="utf-8"><script>${FRAME_SCRIPT}</script><style>${BASE_STYLE}</style>\n${html.replace(/^﻿/, '')}`;
}
