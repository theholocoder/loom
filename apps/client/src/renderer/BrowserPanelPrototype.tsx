import { Bot, Hand, RotateCw, SquareDashedMousePointer, Unplug } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { PageHost, useBrowserPage } from './browser-page-prototype';

type Driver = 'agent' | 'acting' | 'user' | 'picking' | 'gone';

const CAPTION_LINGERS_MS = 1100;
const NUDGE_LASTS_MS = 2600;

function useLingering(sentence: string | undefined): string | undefined {
  const [shown, setShown] = useState(sentence);
  useEffect(() => {
    if (sentence) return setShown(sentence);
    const fade = setTimeout(() => setShown(undefined), CAPTION_LINGERS_MS);
    return () => clearTimeout(fade);
  }, [sentence]);
  return sentence ?? shown;
}

function useNudge(): [boolean, () => void] {
  const [at, setAt] = useState(0);
  useEffect(() => {
    if (!at) return;
    const end = setTimeout(() => setAt(0), NUDGE_LASTS_MS);
    return () => clearTimeout(end);
  }, [at]);
  return [at > 0, () => setAt(Date.now())];
}

const withoutScheme = (url: string) => url.replace(/^https?:\/\//, '').replace(/\/$/, '');

export function BrowserPanelPrototype({ session }: { session: number }) {
  const page = useBrowserPage(session);
  const { state } = page;
  const [address, setAddress] = useState('');
  const [editing, setEditing] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => setAddress(state?.url ?? ''), [state?.url]);
  const acting = useLingering(state?.control === 'agent' ? state.acting : undefined);
  const [nudged, nudge] = useNudge();
  const mine = state?.control === 'user';
  const driver: Driver = state?.gone ? 'gone' : state?.picking ? 'picking' : mine ? 'user' : acting ? 'acting' : 'agent';
  const Who = mine ? Hand : Bot;
  return (
    <div className="bf-panel" data-driver={driver}>
      <div className="bf-bar" role="toolbar" aria-label="Browser">
        {driver === 'picking' ? (
          <div className="bf-picking" role="status">
            <SquareDashedMousePointer className="sm" />
            <span className="bf-picking-what">Click what the agent should look at</span>
            <button type="button" onClick={() => page.pick(false)}>
              Cancel <kbd>Esc</kbd>
            </button>
          </div>
        ) : (
          <>
            <form
              className="bf-address"
              onSubmit={(event) => {
                event.preventDefault();
                page.go(address);
                field.current?.blur();
              }}
            >
              <span className="bf-who" title={mine ? 'You have control of the page' : acting ? 'The agent is using the page' : 'The agent has control of the page'}>
                <Who className="sm" />
              </span>
              <input
                ref={field}
                type="text"
                aria-label="Address"
                spellCheck={false}
                value={editing ? address : withoutScheme(address)}
                onChange={(event) => setAddress(event.target.value)}
                onFocus={(event) => {
                  setEditing(true);
                  const input = event.target;
                  requestAnimationFrame(() => input.select());
                }}
                onBlur={() => {
                  setEditing(false);
                  setAddress(state?.url ?? '');
                }}
              />
              <button className="icon-btn xs bf-reload" type="button" title="Reload the page" aria-label="Reload the page" onClick={page.reload}>
                <RotateCw />
              </button>
            </form>
            {driver !== 'gone' && (
              <button
                type="button"
                className={mine ? 'primary bf-control' : 'bf-control'}
                title={mine ? 'Give the page back to the agent' : 'Use the page yourself. The agent waits until you give it back.'}
                aria-label={mine ? 'Give back' : 'Take control'}
                onClick={mine ? page.giveBack : page.takeControl}
              >
                {mine ? <Bot className="sm" /> : <Hand className="sm" />}
                <span className="bf-control-label">{mine ? 'Give back' : 'Take control'}</span>
              </button>
            )}
          </>
        )}
      </div>
      <PageHost
        session={session}
        state={state}
        tools={
          <>
            {!mine && <div className={acting ? 'bf-veil bf-acting' : 'bf-veil'} onPointerDown={nudge} onWheel={({ clientX: x, clientY: y, deltaX, deltaY }) => page.scroll({ x, y, deltaX, deltaY })} />}
            <div className={state?.hovered ? 'bf-tools bf-shown' : 'bf-tools'}>
              <button className="icon-btn sm" type="button" title="Point at an element for the agent" aria-label="Point at an element for the agent" onClick={() => page.pick(true)}>
                <SquareDashedMousePointer />
              </button>
            </div>
            {!mine && nudged ? (
              <div className="bf-caption bf-nudge">
                <Bot className="sm" />
                <span>The agent has control</span>
                <button type="button" onClick={page.takeControl}>
                  <Hand className="sm" /> Take control
                </button>
              </div>
            ) : (
              !mine && acting && (
                <div className="bf-caption">
                  <span className="bf-pulse" />
                  <span className="bf-sentence">{acting}</span>
                </div>
              )
            )}
          </>
        }
      />
      {state?.gone && (
        <div className="bf-gone" role="alert">
          <Unplug />
          <strong>{state.gone === 'crashed' ? 'The page crashed' : 'The page closed itself'}</strong>
          <span>The agent can’t use it until it is open again.</span>
          <button type="button" onClick={page.reload}>
            <RotateCw className="sm" /> Open it again
          </button>
        </div>
      )}
    </div>
  );
}
