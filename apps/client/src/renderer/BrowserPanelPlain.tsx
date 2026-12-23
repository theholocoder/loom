import { Hand, SquareDashedMousePointer } from 'lucide-react';
import { useEffect, useState } from 'react';
import { PageHost, useBrowserPage } from './browser-page-prototype';

export function BrowserPanelPlain({ session }: { session: number }) {
  const page = useBrowserPage(session);
  const { state } = page;
  const [address, setAddress] = useState('');
  useEffect(() => setAddress(state?.url ?? ''), [state?.url]);
  const mine = state?.control === 'user';
  return (
    <div className="browser-panel">
      <div className="changes-bar browser-bar">
        <form onSubmit={(event) => (event.preventDefault(), page.go(address))}>
          <input type="text" aria-label="Address" spellCheck={false} value={address} onChange={(event) => setAddress(event.target.value)} onFocus={(event) => event.target.select()} />
        </form>
        <button type="button" aria-pressed={mine} className={mine ? 'primary' : undefined} onClick={mine ? page.giveBack : page.takeControl}>
          <Hand className="sm" /> {mine ? 'Give back' : 'Take control'}
        </button>
      </div>
      <PageHost
        session={session}
        state={state}
        tools={
          <div className={state?.hovered ? 'browser-hover shown' : 'browser-hover'}>
            <button className="icon-btn" type="button" title="Pick an element for the prompt" aria-label="Pick an element for the prompt" onClick={() => page.pick(true)}>
              <SquareDashedMousePointer />
            </button>
          </div>
        }
      />
      {state?.gone && (
        <div className="empty browser-gone" role="alert">
          {state.gone === 'crashed' ? 'The page crashed.' : 'The page closed itself.'}
          <button type="button" onClick={page.reload}>Open it again</button>
        </div>
      )}
    </div>
  );
}
