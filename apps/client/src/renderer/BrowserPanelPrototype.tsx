import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { BrowserPrototypeApi, Embedding, PrototypeEvent } from '../shared/browser-panel-prototype';

declare global {
  interface Window {
    loomBrowserPrototype?: BrowserPrototypeApi;
  }
}

export const browserPrototype = window.loomBrowserPrototype;

const COVERS = ['none', 'hide', 'still'] as const;
type Cover = (typeof COVERS)[number];

interface State {
  embedding: Embedding;
  cover: Cover;
  shown: number | undefined;
  drawer: boolean;
  open: { session: number; embedding: Embedding }[];
  events: (PrototypeEvent & { id: number })[];
}

let state: State = { embedding: 'view', cover: 'still', shown: undefined, drawer: false, open: [], events: [] };
const listeners = new Set<() => void>();
const set = (change: Partial<State>) => {
  state = { ...state, ...change };
  listeners.forEach((listener) => listener());
};
const useStore = () => useSyncExternalStore((listener) => (listeners.add(listener), () => listeners.delete(listener)), () => state);
const call = (command: string, args: object) =>
  browserPrototype!.invoke(command, args).catch((error: Error) => set({ events: [...state.events, { id: Date.now(), session: state.shown ?? 0, log: error.message }] }));

let nextEvent = 1;
browserPrototype?.onEvent((event) => set({ events: [...state.events, { ...event, id: nextEvent++ }].slice(-40) }));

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

export function BrowserPanelPrototype({ session }: { session: number }) {
  const { embedding, cover, open, events } = useStore();
  const host = useRef<HTMLDivElement>(null);
  const [address, setAddress] = useState(browserPrototype!.url);
  const [still, setStill] = useState<string>();
  const mine = events.filter((event) => event.session === session);
  const crashed = mine.findLast((event) => event.crashed !== undefined)?.crashed;
  const picked = mine.findLast((event) => event.picked)?.picked;
  const image = usePicture(picked?.image);

  useEffect(() => {
    if (state.open.some((page) => page.session === session && page.embedding === embedding)) return;
    void call('close', { session });
    set({ open: [...state.open.filter((page) => page.session !== session), { session, embedding }] });
    if (embedding === 'view') void call('open', { session, url: browserPrototype!.url });
  }, [session, embedding]);

  useLayoutEffect(() => {
    set({ shown: session, drawer: !!host.current?.closest('.drawer') });
    return () => set({ shown: undefined });
  }, [session, embedding]);

  useLayoutEffect(() => {
    if (embedding !== 'view') return;
    let frame = 0;
    let last = '';
    let hidden = false;
    let picture: string | undefined;
    const reveal = () => {
      hidden = false;
      last = '';
      requestAnimationFrame(() => requestAnimationFrame(() => setStill(undefined)));
    };
    const cover_ = async () => {
      hidden = true;
      last = '';
      if (cover !== 'still') return void call('place', { session, visible: false });
      const png = (await call('still', { session })) as Uint8Array<ArrayBuffer>;
      picture = URL.createObjectURL(new Blob([png], { type: 'image/png' }));
      setStill(picture);
      requestAnimationFrame(() => requestAnimationFrame(() => hidden && void call('place', { session, visible: false })));
    };
    const follow = () => {
      frame = requestAnimationFrame(follow);
      if (!host.current) return;
      const isCovered = cover !== 'none' && covered(host.current);
      if (isCovered !== hidden) {
        if (isCovered) void cover_();
        else reveal();
      }
      if (hidden) return;
      const { x, y, width, height } = host.current.getBoundingClientRect();
      const key = `${x} ${y} ${width} ${height} ${window.devicePixelRatio}`;
      if (key === last) return;
      last = key;
      void call('place', { session, rect: { x, y, width, height }, visible: true });
    };
    follow();
    return () => {
      cancelAnimationFrame(frame);
      if (picture) URL.revokeObjectURL(picture);
      setStill(undefined);
      void call('place', { session, visible: false });
    };
  }, [session, embedding, cover, open]);

  const demo = (wait: number) => setTimeout(() => void call('demo', { session }), wait);
  return (
    <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, padding: 6, borderBottom: '1px solid var(--line)' }}>
        <select aria-label="Embedding" value={embedding} onChange={(e) => set({ embedding: e.target.value as Embedding })}>
          <option value="view">WebContentsView</option>
          <option value="webview">webview tag</option>
        </select>
        {embedding === 'view' && (
          <select aria-label="Under a menu" value={cover} onChange={(e) => set({ cover: e.target.value as Cover })}>
            <option value="none">Under a menu: do nothing</option>
            <option value="hide">Under a menu: hide the page</option>
            <option value="still">Under a menu: show a still image</option>
          </select>
        )}
        <form onSubmit={(e) => (e.preventDefault(), void call('navigate', { session, url: address }))} style={{ flex: '1 1 160px', display: 'flex' }}>
          <input aria-label="Address" value={address} onChange={(e) => setAddress(e.target.value)} style={{ flex: 1, minWidth: 0 }} />
        </form>
        <button className="btn sm" type="button" title="Reload the page" onClick={() => void call('reload', { session })}>Reload</button>
        <button className="btn sm" type="button" title="Pick an element on the page" onClick={() => void call('pick', { session })}>Pick</button>
        <button className="btn sm" type="button" title="The agent types and clicks now" onClick={() => demo(0)}>Agent</button>
        <button className="btn sm" type="button" title="The agent types and clicks in 5 seconds" onClick={() => demo(5000)}>Agent in 5 s</button>
      </div>
      <div ref={host} className="browser-prototype-host" style={{ flex: 1, minHeight: 0, marginLeft: 3, position: 'relative', anchorName: '--browser-prototype', background: 'var(--panel2)' } as React.CSSProperties}>
        {still && <img alt="" src={still} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }} />}
        {crashed && embedding === 'view' && <p style={{ padding: 16 }}>The page crashed.</p>}
      </div>
      <div role="log" aria-label="Browser prototype log" style={{ height: 96, overflow: 'auto', padding: 6, borderTop: '1px solid var(--line)', font: '11px var(--mono, monospace)' }}>
        {picked && (
          <div>
            <code>{picked.selector}</code> <code>{picked.html.slice(0, 160)}</code>
            {image && <img alt="Picked element" src={image} style={{ display: 'block', maxHeight: 40, maxWidth: '100%' }} />}
          </div>
        )}
        {mine.slice(-8).reverse().map((event) => <div key={event.id}>{event.log}</div>)}
      </div>
    </div>
  );
}

function usePicture(png: Uint8Array | undefined): string | undefined {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!png) return;
    const made = URL.createObjectURL(new Blob([png as Uint8Array<ArrayBuffer>], { type: 'image/png' }));
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [png]);
  return url;
}

export function BrowserPrototypeLayer() {
  const { open, shown, drawer } = useStore();
  return (
    <>
      {open.filter((page) => page.embedding === 'webview').map(({ session }) => (
        <Webview key={session} session={session} shown={shown === session} drawer={drawer} />
      ))}
    </>
  );
}

function Webview({ session, shown, drawer }: { session: number; shown: boolean; drawer: boolean }) {
  const element = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const tag = element.current as Electron.WebviewTag;
    const adopt = () => void call('adopt', { session, contents: tag.getWebContentsId() });
    const events = ['did-attach', 'dom-ready'];
    events.forEach((event) => tag.addEventListener(event, adopt));
    return () => events.forEach((event) => tag.removeEventListener(event, adopt));
  }, [session]);
  return (
    <webview
      ref={element as never}
      className={shown ? 'browser-prototype-webview shown' : 'browser-prototype-webview'}
      data-drawer={drawer}
      src={browserPrototype!.url}
      partition={`browser-prototype-${session}`}
    />
  );
}
