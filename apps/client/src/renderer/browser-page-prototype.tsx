import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { BROWSER_OVERLAY, type BrowserPrototypeApi, type PageState, type PickedElement, type Wheel } from '../shared/browser-panel-prototype';

declare global {
  interface Window {
    loomBrowserPrototype?: BrowserPrototypeApi;
  }
}

export const browserPrototype = window.loomBrowserPrototype;

let pages: Record<number, PageState> = {};
const listeners = new Set<() => void>();
const call = (command: string, args: object) => browserPrototype!.invoke(command, args).catch((error: Error) => console.warn(error.message));

browserPrototype?.onEvent((event) => {
  if ('picked' in event) return addToPrompt(event.picked);
  pages = { ...pages, [event.state.session]: event.state };
  listeners.forEach((listener) => listener());
});

function addToPrompt({ url, selector, html, image }: PickedElement): void {
  const prompt = document.querySelector<HTMLElement>('.main .composer [aria-label="Prompt"]');
  if (!prompt) return;
  const picture = new DataTransfer();
  picture.items.add(new File([image as Uint8Array<ArrayBuffer>], 'picked-element.png', { type: 'image/png' }));
  const text = new DataTransfer();
  text.setData('text/plain', `\`${selector}\` on ${url}\n\`\`\`html\n${html.slice(0, 600)}\n\`\`\`\n`);
  prompt.focus();
  for (const clipboardData of [picture, text]) prompt.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
}

export interface BrowserPage {
  state: PageState | undefined;
  go(address: string): void;
  reload(): void;
  takeControl(): void;
  giveBack(): void;
  pick(on: boolean): void;
  scroll(wheel: Wheel): void;
}

export function useBrowserPage(session: number): BrowserPage {
  const state = useSyncExternalStore((listener) => (listeners.add(listener), () => listeners.delete(listener)), () => pages[session]);
  const open = () => call('open', { session, url: state?.url ?? browserPrototype!.url });
  useEffect(() => void open(), [session]);
  const picking = !!state?.picking;
  useEffect(() => {
    if (!picking) return;
    const cancel = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      void call('pick', { session, on: false });
    };
    window.addEventListener('keydown', cancel, true);
    return () => window.removeEventListener('keydown', cancel, true);
  }, [picking, session]);
  return {
    state,
    go: (url) => void call('navigate', { session, url }),
    reload: () => void (state?.gone === 'closed' ? open() : call('reload', { session })),
    takeControl: () => void call('control', { session, control: 'user' }),
    giveBack: () => void call('control', { session, control: 'agent' }),
    pick: (on) => void call('pick', { session, on }),
    scroll: (wheel) => void call('scroll', { session, ...wheel }),
  };
}

const OVER_THE_PAGE = '.popover, .scrim, .page-window-scrim, .session-hover-card, .toast-region > *, .drawer-scrim, .panel-drop-strip, dialog[open]';

function covered(host: HTMLElement): boolean {
  if (document.querySelector('.panel-tab.dragged')) return true;
  const page = host.getBoundingClientRect();
  return [...document.querySelectorAll(OVER_THE_PAGE)].some((element) => {
    if (element.matches('.drawer-scrim') && host.closest('.drawer')) return false;
    const over = element.getBoundingClientRect();
    return over.left < page.right && over.right > page.left && over.top < page.bottom && over.bottom > page.top;
  });
}

export function PageHost({ session, state, tools }: { session: number; state: PageState | undefined; tools?: ReactNode }) {
  const host = useRef<HTMLDivElement>(null);
  const [still, setStill] = useState<string>();
  const [isCovered, setCovered] = useState(false);
  const gone = !!state?.gone;
  const opened = !!state;
  useLayoutEffect(() => {
    if (gone || !opened) return;
    let frame = 0;
    let last = '';
    let hidden = false;
    let picture: string | undefined;
    const cover = async () => {
      hidden = true;
      const png = (await call('still', { session })) as Uint8Array<ArrayBuffer> | undefined;
      if (!hidden || !png) return;
      picture = URL.createObjectURL(new Blob([png], { type: 'image/png' }));
      setStill(picture);
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (!hidden) return;
        setCovered(true);
        void call('place', { session, visible: false });
      }));
    };
    const reveal = () => {
      hidden = false;
      last = '';
      setCovered(false);
      requestAnimationFrame(() => requestAnimationFrame(() => setStill(undefined)));
    };
    const follow = () => {
      frame = requestAnimationFrame(follow);
      if (!host.current) return;
      const now = covered(host.current);
      if (now !== hidden) void (now ? cover() : reveal());
      if (hidden) return;
      const { x, y, width, height } = host.current.getBoundingClientRect();
      const key = `${x} ${y} ${width} ${height} ${window.devicePixelRatio}`;
      if (key === last) return;
      last = key;
      void call('place', { session, rect: { x, y, width, height }, visible: true });
    };
    follow();
    return () => {
      hidden = false;
      cancelAnimationFrame(frame);
      if (picture) URL.revokeObjectURL(picture);
      setStill(undefined);
      setCovered(false);
      void call('place', { session, visible: false });
    };
  }, [session, gone, opened]);
  return (
    <div ref={host} className="browser-page">
      {still && <img alt="" src={still} />}
      {tools && state && !gone && !state.picking && !isCovered && <PageOverlay host={host} whole={state.control === 'agent'}>{tools}</PageOverlay>}
    </div>
  );
}

let overlay: Window | undefined;

function overlayWindow(): Window | undefined {
  if (overlay && !overlay.closed) return overlay;
  overlay = window.open('about:blank', BROWSER_OVERLAY) ?? undefined;
  if (!overlay) return undefined;
  const { document: page } = overlay;
  for (const style of document.querySelectorAll('style, link[rel="stylesheet"]')) {
    const copy = page.importNode(style, true);
    if (style instanceof HTMLLinkElement) (copy as HTMLLinkElement).href = style.href;
    page.head.append(copy);
  }
  page.body.className = 'browser-overlay';
  const dress = () => {
    for (const { name, value } of document.documentElement.attributes) page.documentElement.setAttribute(name, value);
    page.documentElement.classList.add('browser-overlay');
  };
  dress();
  new MutationObserver(dress).observe(document.documentElement, { attributes: true });
  return overlay;
}

function PageOverlay({ host, whole, children }: { host: RefObject<HTMLDivElement | null>; whole: boolean; children: ReactNode }) {
  const [root] = useState(() => overlayWindow()?.document.body);
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    let frame = 0;
    let last = '';
    const follow = () => {
      frame = requestAnimationFrame(follow);
      if (!host.current || !box.current) return;
      const page = host.current.getBoundingClientRect();
      const own = box.current.getBoundingClientRect();
      const rect = whole ? page : { x: page.right - own.width, y: page.y, width: own.width, height: own.height };
      const key = `${rect.x} ${rect.y} ${rect.width} ${rect.height} ${window.devicePixelRatio}`;
      if (key === last) return;
      last = key;
      void call('overlay', { rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height }, visible: rect.width > 0 && rect.height > 0 });
    };
    follow();
    return () => {
      cancelAnimationFrame(frame);
      void call('overlay', { visible: false });
    };
  }, [whole]);
  return root ? createPortal(<div ref={box} className={whole ? 'browser-tools whole' : 'browser-tools'}>{children}</div>, root) : null;
}
