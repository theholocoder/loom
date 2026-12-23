import './browser-panel.css';
import { Bot, Globe, Hand, RotateCw, Unplug } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Session } from '../shared/api';
import type { BrowserPage, BrowserProblem, Control } from '../shared/browser';
import { ErrorAlert, useAction } from './action';
import { AgentHasPage, useLingering } from './AgentHasPage';
import { useApi, useTopic } from './api';
import { PageView } from './PageView';
import { useServers } from './Servers';

const withoutScheme = (url: string) => url.replace(/^https?:\/\//, '').replace(/\/$/, '');

function problemText(problem: BrowserProblem, url: string): { title: string; text: string } {
  switch (problem.kind) {
    case 'crashed':
      return { title: 'The page crashed', text: 'The agent can’t use it until it is open again.' };
    case 'closed':
      return { title: 'The page closed itself', text: 'The agent can’t use it until it is open again.' };
    case 'unreachable':
      return { title: `Can’t reach ${withoutScheme(url)}`, text: problem.why };
  }
}

export function BrowserPanel({ session }: { session: Session }) {
  const api = useApi();
  const page = useTopic('browserPage', { sessionId: session.id });
  const { error, run } = useAction();
  const open = (address: string) => run(() => api.invoke('browser.open', { id: session.id, address }));
  const reload = () => run(() => api.invoke('browser.reload', { id: session.id }));
  const control = (who: Control) => run(() => api.invoke('browser.control', { id: session.id, control: who }));
  const acting = useLingering(page?.control === 'agent' ? page.acting : undefined);
  if (page === undefined) return null;
  const usable = page && !page.problem;
  const driver: Driver = page?.control === 'user' ? 'user' : acting ? 'acting' : 'agent';
  return (
    <div className="browser-panel" data-driver={usable ? driver : undefined}>
      <div className="browser-bar" role="toolbar" aria-label="Browser">
        <AddressBar page={page} driver={usable ? driver : undefined} onOpen={open} onReload={reload} />
        {usable && <ControlButton mine={driver === 'user'} onControl={control} />}
      </div>
      <ErrorAlert error={error} />
      {!page ? <NoPage session={session} onOpen={open} /> : page.problem ? <Problem page={page} problem={page.problem} onReload={reload} /> : (
        <PageView
          sessionId={session.id}
          over={
            page.control === 'agent' && (
              <AgentHasPage acting={acting} onTakeControl={() => control('user')} onScroll={(at, by) => void api.invoke('browser.scroll', { id: session.id, at, by }).catch(() => undefined)} />
            )
          }
        />
      )}
    </div>
  );
}

type Driver = 'agent' | 'acting' | 'user';

const WHO: Record<Driver, string> = { agent: 'The agent has control of the page', acting: 'The agent is using the page', user: 'You have control of the page' };

function ControlButton({ mine, onControl }: { mine: boolean; onControl: (who: Control) => void }) {
  const label = mine ? 'Give back' : 'Take control';
  return (
    <button
      type="button"
      className={mine ? 'primary browser-control' : 'browser-control'}
      title={mine ? 'Give the page back to the agent' : 'Use the page yourself. The agent waits until you give it back.'}
      aria-label={label}
      onClick={() => onControl(mine ? 'agent' : 'user')}
    >
      {mine ? <Bot className="sm" /> : <Hand className="sm" />}
      <span className="browser-control-label">{label}</span>
    </button>
  );
}

function AddressBar({ page, driver, onOpen, onReload }: { page: BrowserPage | null; driver: Driver | undefined; onOpen: (address: string) => void; onReload: () => void }) {
  const [typed, setTyped] = useState<string>();
  const field = useRef<HTMLInputElement>(null);
  const url = page?.url ?? '';
  const editing = typed !== undefined;
  useLayoutEffect(() => {
    if (editing) field.current?.select();
  }, [editing]);
  useEffect(() => {
    if (!page) field.current?.focus();
  }, [!page]);
  return (
    <form
      className="browser-address"
      onSubmit={(event) => {
        event.preventDefault();
        if (typed?.trim()) onOpen(typed);
        field.current?.blur();
      }}
    >
      {driver && (
        <span className="browser-who" role="img" aria-label={WHO[driver]} title={WHO[driver]}>
          {driver === 'user' ? <Hand className="sm" /> : <Bot className="sm" />}
        </span>
      )}
      <input
        ref={field}
        type="text"
        aria-label="Address"
        placeholder="Type an address, such as localhost:3000"
        spellCheck={false}
        value={typed ?? withoutScheme(url)}
        onChange={(event) => setTyped(event.target.value)}
        onMouseDown={(event) => {
          if (editing) return;
          event.preventDefault();
          event.currentTarget.focus();
        }}
        onFocus={() => setTyped(url)}
        onBlur={() => setTyped(undefined)}
      />
      {page && (
        <button className="icon-btn xs browser-reload" type="button" title="Reload the page" aria-label="Reload the page" onClick={onReload}>
          <RotateCw />
        </button>
      )}
    </form>
  );
}

function NoPage({ session, onOpen }: { session: Session; onOpen: (address: string) => void }) {
  const servers = useServers(session) ?? [];
  const ports = servers.flatMap(({ key, name, ports }) => ports.map((port) => ({ key, name, port })));
  return (
    <div className="browser-empty">
      <Globe />
      {ports.length ? (
        <>
          <strong>Open one of this Session’s servers</strong>
          <ul aria-label="Servers to open">
            {ports.map(({ key, name, port }) => (
              <li key={`${key}:${port}`}>
                <button type="button" onClick={() => onOpen(String(port))}>
                  {name} <span className="tech">:{port}</span>
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <>
          <strong>No page is open</strong>
          <span>Type an address above. A server this Session runs shows here.</span>
        </>
      )}
    </div>
  );
}

function Problem({ page, problem, onReload }: { page: BrowserPage; problem: BrowserProblem; onReload: () => void }) {
  const { title, text } = problemText(problem, page.url);
  return (
    <div className="browser-empty" role="alert">
      <Unplug />
      <strong>{title}</strong>
      <span>{text}</span>
      <button type="button" onClick={onReload}>
        <RotateCw className="sm" /> {problem.kind === 'unreachable' ? 'Try again' : 'Open it again'}
      </button>
    </div>
  );
}
