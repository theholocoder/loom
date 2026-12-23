import { CircleSlash, Hand, SquareDashedMousePointer, Unplug } from 'lucide-react';
import { useEffect, useRef, useState, type CSSProperties, type MouseEvent } from 'react';
import type { PageState } from '../shared/browser-panel-prototype';
import { PageHost, useBrowserPage, type BrowserPage } from './browser-page-prototype';

const BETWEEN_ACTIONS_MS = 1500;

type Mode = 'rest' | 'acting' | 'yours' | 'picking' | 'gone';

export function BrowserPanelOpus({ session }: { session: number }) {
  const page = useBrowserPage(session);
  const { state } = page;
  const doing = useSteady(state?.acting);
  const mode = modeOf(state, !!doing);
  return (
    <div className="bo-panel" data-mode={mode}>
      {mode === 'picking' ? <PickingBar onCancel={() => page.pick(false)} /> : <PageBar page={page} mode={mode} />}
      <div className="bo-frame">
        <PageHost session={session} state={state} tools={state?.control === 'user' ? <OwnTools page={page} /> : <WatchedPage page={page} doing={doing} />} />
        {state?.gone && <Gone gone={state.gone} onReopen={page.reload} />}
      </div>
    </div>
  );
}

function modeOf(state: PageState | undefined, acting: boolean): Mode {
  if (!state) return 'rest';
  if (state.gone) return 'gone';
  if (state.picking) return 'picking';
  if (state.control === 'user') return 'yours';
  return acting ? 'acting' : 'rest';
}

function useSteady(acting: string | undefined): string | undefined {
  const [steady, setSteady] = useState(acting);
  useEffect(() => {
    if (acting) return setSteady(acting);
    const timer = setTimeout(() => setSteady(undefined), BETWEEN_ACTIONS_MS);
    return () => clearTimeout(timer);
  }, [acting]);
  return steady;
}

function PageBar({ page, mode }: { page: BrowserPage; mode: Mode }) {
  const yours = mode === 'yours';
  return (
    <div className="bo-bar">
      <Address url={page.state?.url ?? ''} onGo={page.go} />
      {page.state && mode !== 'gone' && (
        <button type="button" className={yours ? 'primary bo-drive' : 'bo-drive'} title={yours ? 'The agent can’t use the page until you give it back' : 'Use the page yourself. The agent waits until you give it back.'} onClick={yours ? page.giveBack : page.takeControl}>
          <Hand className="sm" />
          {yours ? 'Give back' : 'Take control'}
        </button>
      )}
    </div>
  );
}

function Address({ url, onGo }: { url: string; onGo: (address: string) => void }) {
  const [typed, setTyped] = useState<string>();
  const input = useRef<HTMLInputElement>(null);
  return (
    <form
      className="bo-address"
      onSubmit={(event) => {
        event.preventDefault();
        onGo(typed ?? url);
        input.current?.blur();
      }}
    >
      <input
        ref={input}
        type="text"
        aria-label="Address"
        title={url}
        spellCheck={false}
        value={typed ?? withoutHttp(url)}
        onChange={(event) => setTyped(event.target.value)}
        onFocus={() => {
          setTyped(url);
          requestAnimationFrame(() => input.current?.select());
        }}
        onBlur={() => setTyped(undefined)}
        onKeyDown={(event) => event.key === 'Escape' && input.current?.blur()}
      />
    </form>
  );
}

function withoutHttp(url: string): string {
  return url.replace(/^http:\/\//, '').replace(/^([^/]+)\/$/, '$1');
}

function PickingBar({ onCancel }: { onCancel: () => void }) {
  return (
    <div className="bo-bar" role="status">
      <SquareDashedMousePointer className="sm bo-picking-mark" />
      <span className="bo-picking">Click an element</span>
      <button type="button" className="bo-drive" onClick={onCancel}>
        Cancel <kbd>Esc</kbd>
      </button>
    </div>
  );
}

function OwnTools({ page }: { page: BrowserPage }) {
  return (
    <div className={page.state?.hovered ? 'bo-tools bo-shown' : 'bo-tools'}>
      <PointOut page={page} small />
    </div>
  );
}

function WatchedPage({ page, doing }: { page: BrowserPage; doing: string | undefined }) {
  const [asked, setAsked] = useState<{ x: number; y: number }>();
  const ask = ({ clientX, clientY }: MouseEvent) => setAsked({ x: clientX, y: clientY });
  return (
    <div className="bo-sheet" onMouseLeave={() => setAsked(undefined)} onClick={ask} onWheel={ask}>
      <div className="bo-tools" onClick={(event) => event.stopPropagation()}>
        <PointOut page={page} />
      </div>
      {doing && (
        <div className="bo-doing" role="status">
          {doing}
        </div>
      )}
      {asked && (
        <div className="bo-ask" style={{ '--bo-x': `${asked.x}px`, '--bo-y': `${asked.y}px` } as CSSProperties} onClick={(event) => event.stopPropagation()}>
          The agent has control
          <button type="button" className="primary" onClick={page.takeControl}>
            Take control
          </button>
        </div>
      )}
    </div>
  );
}

function PointOut({ page, small = false }: { page: BrowserPage; small?: boolean }) {
  return (
    <button type="button" className={small ? 'bo-tool bo-small' : 'bo-tool'} aria-label="Point out" title="Show the agent an element: it goes to your prompt, where you can add a note" onClick={() => page.pick(true)}>
      <SquareDashedMousePointer className="sm" />
      {!small && 'Point out'}
    </button>
  );
}

function Gone({ gone, onReopen }: { gone: NonNullable<PageState['gone']>; onReopen: () => void }) {
  const Icon = gone === 'crashed' ? Unplug : CircleSlash;
  return (
    <div className="bo-gone" role="alert">
      <Icon />
      <h2>{gone === 'crashed' ? 'The page crashed' : 'The page closed itself'}</h2>
      <button type="button" onClick={onReopen}>
        Open it again
      </button>
    </div>
  );
}
