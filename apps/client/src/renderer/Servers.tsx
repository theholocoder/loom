import { CircleStop, Container, ExternalLink, Server as ServerIcon } from 'lucide-react';
import { useRef, useState } from 'react';
import type { LoomApi, Server, Session } from '../shared/api';
import { runsHere } from './machines';
import { useApi, useTopic } from './api';
import { formatDuration } from './Dashboard';
import { DetailsRow } from './DetailsRow';
import { GlanceChip, useChipAnchor } from './GlanceStrip';
import { useNow } from './now';
import { Popover } from './Popover';
import { attempt } from './attempt';
import { countText } from '../shared/counted';

export function useServers(session: Session): Server[] | undefined {
  const servers = useTopic('servers', { sessionId: session.id });
  return session.status === 'archived' ? undefined : servers;
}

export function ServersChip({ session, servers, open, onToggle, onShowBrowser, onError }: { session: Session; servers: Server[] | undefined; open: boolean; onToggle: () => void; onShowBrowser: () => void; onError: (message: string | undefined) => void }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const anchor = useChipAnchor('servers', trigger);
  if (!servers?.length) return null;
  const label = countText(servers.length, 'server');
  return (
    <GlanceChip id="servers">
      <button ref={trigger} type="button" title={servers.map((s) => s.name).join(', ')} aria-label={`${label} running`} aria-haspopup="dialog" aria-expanded={open} onClick={onToggle}>
        <ServerIcon className="sm" />
        {label}
      </button>
      {open && (
        <Popover anchor={anchor} role="dialog" label="Servers" className="details" onClose={onToggle}>
          <ServersGroup session={session} servers={servers} onShowBrowser={onShowBrowser} onClose={onToggle} onError={onError} />
        </Popover>
      )}
    </GlanceChip>
  );
}

function ServersGroup({ session, servers, onShowBrowser, onClose, onError }: { session: Session; servers: Server[]; onShowBrowser: () => void; onClose: () => void; onError: (message: string | undefined) => void }) {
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
  const browserOn = useTopic('settings')?.browser ?? false;
  const openOutside = (port: number) => attempt(onError, () => api.invoke('links.open', { url: `http://localhost:${port}` }));
  const openInPanel = (port: number) =>
    attempt(onError, async () => {
      await api.invoke('browser.open', { id: session.id, address: String(port) });
      onShowBrowser();
      onClose();
    });
  return (
    <section aria-label="Servers">
      <div className="servers-head">
        <h4 tabIndex={-1} data-autofocus>
          <ServerIcon className="sm" />
          Servers
        </h4>
        <span className="muted">{servers.length} running</span>
        {servers.length > 1 && (
          <button className="sm" type="button" disabled={servers.every((s) => stopping.has(s.key))} onClick={() => stop(servers.map((s) => s.key))}>
            Stop all
          </button>
        )}
      </div>
      <ul className="details-list">
        {servers.map((server) => (
          <ServerRow key={server.key} server={server} name={shortName(server, servers)} now={now} stopping={stopping.has(server.key)} onStop={() => stop([server.key])} onOpenPort={!runsHere(session) ? undefined : browserOn ? openInPanel : openOutside} onOpenOutside={runsHere(session) && browserOn ? openOutside : undefined} />
        ))}
      </ul>
    </section>
  );
}

const UPTIME_TICK_MS = 15_000;

function shortName(server: Server, servers: Server[]): string {
  if (server.kind !== 'container' || !server.service) return server.name;
  const replicas = servers.filter((s) => s.kind === 'container' && s.service === server.service);
  return replicas.length > 1 ? server.name : server.service;
}

function lookOf(server: Server) {
  return server.kind === 'container'
    ? { Icon: Container, what: 'Container', detail: `${server.name}\n${server.image}` }
    : { Icon: ServerIcon, what: `Local server · pid ${server.pid}`, detail: server.command };
}

function ServerRow({ server, name, now, stopping, onStop, onOpenPort, onOpenOutside }: { server: Server; name: string; now: number; stopping: boolean; onStop: () => void; onOpenPort?: (port: number) => void; onOpenOutside?: (port: number) => void }) {
  const { Icon, what, detail } = lookOf(server);
  const facts = server.startedAt === undefined ? what : `${what} · up ${formatDuration(Math.max(0, now - server.startedAt))}`;
  return (
    <DetailsRow
      label={name}
      Icon={Icon}
      title={
        <span className="ellipsis" title={detail}>
          {name}
        </span>
      }
      facts={facts}
    >
      <div className="server-ports">
        {server.ports.map((port) =>
          onOpenPort ? (
            <button key={port} type="button" className="port tech" title={`Open localhost:${port}`} onClick={() => onOpenPort(port)}>
              :{port}
            </button>
          ) : (
            <span key={port} className="port tech">
              :{port}
            </span>
          ),
        )}
        {onOpenOutside && server.ports[0] !== undefined && (
          <button type="button" className="icon-btn sm" title="Open in your own browser" aria-label={`Open ${name} in your own browser`} onClick={() => onOpenOutside(server.ports[0]!)}>
            <ExternalLink />
          </button>
        )}
      </div>
      <button className="icon-btn sm" type="button" title={`Stop ${name}`} aria-label={`Stop ${name}`} disabled={stopping} onClick={onStop}>
        <CircleStop />
      </button>
    </DetailsRow>
  );
}

export function worktreeServers(api: LoomApi, id: number): Promise<Server[]> {
  return api.invoke('sessions.worktreeServers', { id }).catch(() => []);
}
