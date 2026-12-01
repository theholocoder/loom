import { CircleStop, Container, Server as ServerIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Server, Session } from '../shared/api';
import { useApi, useTopic } from './api';
import { formatDuration } from './Dashboard';
import { Popover } from './Popover';
import { attempt } from './SessionDetails';

export function useServers(session: Session): Server[] | undefined {
  const servers = useTopic('servers', { sessionId: session.id });
  return session.status === 'archived' ? undefined : servers;
}

export function ServersChip({ session, servers, open, onToggle, onError }: { session: Session; servers: Server[] | undefined; open: boolean; onToggle: () => void; onError: (message: string | undefined) => void }) {
  const trigger = useRef<HTMLButtonElement>(null);
  if (!servers?.length) return null;
  const label = servers.length === 1 ? '1 server' : `${servers.length} servers`;
  return (
    <span className="g-chip">
      <button ref={trigger} type="button" title={servers.map((s) => s.name).join(', ')} aria-label={`${label} running`} aria-haspopup="dialog" aria-expanded={open} onClick={onToggle}>
        <ServerIcon className="sm" />
        {label}
      </button>
      {open && (
        <Popover anchor={trigger} role="dialog" label="Servers" className="details" onClose={onToggle}>
          <h4 tabIndex={-1} data-autofocus>
            <ServerIcon className="sm" />
            Servers
          </h4>
          <ServersGroup session={session} servers={servers} onError={onError} />
        </Popover>
      )}
    </span>
  );
}

export function ServersGroup({ session, servers, onError }: { session: Session; servers: Server[]; onError: (message: string | undefined) => void }) {
  const api = useApi();
  const [stopping, setStopping] = useState<ReadonlySet<string>>(new Set());
  const stop = (keys: string[]) => {
    setStopping((was) => new Set([...was, ...keys]));
    attempt(onError, () =>
      api.invoke('sessions.stopServers', { id: session.id, keys }).finally(() =>
        setStopping((was) => {
          const left = new Set(was);
          for (const key of keys) left.delete(key);
          return left;
        }),
      ),
    );
  };
  const now = useNow(UPTIME_TICK_MS);
  const openPort = (port: number) => attempt(onError, () => api.invoke('links.open', { url: `http://localhost:${port}` }));
  return (
    <section className="details-group" aria-label="Servers">
      <dl>
        <div className="fact">
          <dt>Servers</dt>
          <dd>
            <span className="value">{servers.length} running</span>
            {servers.length > 1 && (
              <span className="fact-actions">
                <button className="sm" type="button" disabled={servers.every((s) => stopping.has(s.key))} onClick={() => stop(servers.map((s) => s.key))}>
                  Stop all
                </button>
              </span>
            )}
          </dd>
        </div>
        {servers.map((server) => (
          <div className="fact server" key={server.key}>
            <dt className="server-kind">
              {server.kind === 'container' ? <Container className="sm" /> : <ServerIcon className="sm" />}
              {server.kind === 'container' ? 'Container' : 'Process'}
            </dt>
            <dd>
              <span className="value">
                <span className="tech server-name" title={server.kind === 'local' ? server.command : server.image}>
                  {server.name}
                </span>
                {server.ports.map((port) => (
                  <button key={port} type="button" className="port tech" title={`Open localhost:${port}`} onClick={() => openPort(port)}>
                    :{port}
                  </button>
                ))}
                <span className="muted">{serverFacts(server, now)}</span>
              </span>
              <span className="fact-actions">
                <button className="icon-btn sm" type="button" title={`Stop ${server.name}`} aria-label={`Stop ${server.name}`} disabled={stopping.has(server.key)} onClick={() => stop([server.key])}>
                  <CircleStop />
                </button>
              </span>
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

const UPTIME_TICK_MS = 15_000;

function useNow(everyMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs]);
  return now;
}

function serverFacts(server: Server, now: number): string {
  const what = server.kind === 'container' ? server.image : `pid ${server.pid}`;
  return server.startedAt === undefined ? what : `${what} · up ${formatDuration(Math.max(0, now - server.startedAt))}`;
}
