import type { Server, Session } from '../../shared/api';
import { baseName, slashed } from '../../shared/paths';
import type { Clock, TimerHandle } from '../clock';
import { exec, type BridgeCall } from '../environments/exec';

export const SERVERS_POLL_MS = 10_000;

const DOCKER_TIMEOUT_MS = 10_000;
const DOCKER_STOP_TIMEOUT_MS = 60_000;
const LISTENERS_TIMEOUT_MS = 10_000;
const LISTENER_STOP_TIMEOUT_MS = 30_000;
const COMPOSE_WORKING_DIR = 'com.docker.compose.project.working_dir';

export interface ServersOptions {
  clock: Clock;
  sessions: () => Session[];
  environmentId: (session: Session) => string | undefined;
  call: (environmentId: string) => BridgeCall | undefined;
  focused: () => boolean;
  worktreeGoesOnClose: (sessionId: number) => boolean;
}

interface FoundContainer {
  id: string;
  name: string;
  image: string;
  ports: number[];
  startedAt?: number;
  places: string[];
}

interface FoundListener {
  pid: number;
  ports: number[];
  cwd: string;
  command: string;
  startedAt?: number;
}

interface Scan {
  containers: FoundContainer[];
  listeners: FoundListener[];
}

interface DockerInspect {
  Id: string;
  Name: string;
  Config?: { Image?: string; Labels?: Record<string, string> | null };
  State?: { Running?: boolean; StartedAt?: string };
  Mounts?: Array<{ Type?: string; Source?: string }> | null;
  NetworkSettings?: { Ports?: Record<string, Array<{ HostPort?: string }> | null> | null };
}

export class Servers {
  private readonly listeners = new Map<number, Set<(servers: Server[]) => void>>();
  private readonly latest = new Map<number, Server[]>();
  private readonly scans = new Map<string, Promise<Scan>>();
  private timer: TimerHandle | undefined;
  private stopped = false;

  constructor(private readonly options: ServersOptions) {}

  subscribe(sessionId: number, listener: (servers: Server[]) => void): () => void {
    let listening = this.listeners.get(sessionId);
    if (!listening) this.listeners.set(sessionId, (listening = new Set()));
    listening.add(listener);
    listener(this.latest.get(sessionId) ?? []);
    void this.refresh([sessionId]);
    this.schedule();
    return () => {
      listening.delete(listener);
      if (listening.size) return;
      this.listeners.delete(sessionId);
      this.latest.delete(sessionId);
    };
  }

  async list(sessionId: number): Promise<Server[]> {
    const session = this.session(sessionId);
    const environmentId = this.options.environmentId(session);
    if (environmentId === undefined) return [];
    return this.serversOf(session, await this.scan(environmentId));
  }

  async stop(sessionId: number, keys: string[]): Promise<void> {
    const servers = await this.list(sessionId);
    const chosen = keys.map((key) => {
      const server = servers.find((s) => s.key === key);
      if (!server) throw new Error(`${key} isn't one of this Session's servers.`);
      return server;
    });
    const environmentId = this.options.environmentId(this.session(sessionId));
    if (environmentId !== undefined) await this.stopIn(environmentId, chosen);
  }

  closing(sessionId: number): Promise<Server[]> {
    return this.options.worktreeGoesOnClose(sessionId) ? this.list(sessionId) : Promise.resolve([]);
  }

  async stopClosing(sessionId: number): Promise<void> {
    const servers = await this.closing(sessionId);
    const environmentId = this.options.environmentId(this.session(sessionId));
    if (servers.length && environmentId !== undefined) await this.stopIn(environmentId, servers);
  }

  private async stopIn(environmentId: string, servers: Server[]): Promise<void> {
    const call = this.options.call(environmentId);
    if (!call) throw new Error('The Environment is not connected.');
    try {
      await stopServers(call, servers);
    } finally {
      this.scans.delete(environmentId);
      await this.refresh(this.watchedIn(environmentId));
    }
  }

  close(): void {
    this.stopped = true;
    if (this.timer !== undefined) this.options.clock.clearTimeout(this.timer);
    this.timer = undefined;
  }

  private session(id: number): Session {
    const session = this.options.sessions().find((s) => s.id === id);
    if (!session) throw new Error(`unknown Session ${id}`);
    return session;
  }

  private schedule(): void {
    if (this.stopped || this.timer !== undefined || !this.listeners.size) return;
    this.timer = this.options.clock.setTimeout(() => {
      this.timer = undefined;
      if (this.options.focused()) void this.refresh([...this.listeners.keys()]).finally(() => this.schedule());
      else this.schedule();
    }, SERVERS_POLL_MS);
  }

  private watchedIn(environmentId: string): number[] {
    return [...this.listeners.keys()].filter((id) => {
      const session = this.options.sessions().find((s) => s.id === id);
      return session && this.options.environmentId(session) === environmentId;
    });
  }

  private async refresh(sessionIds: number[]): Promise<void> {
    const sessions = this.options.sessions().filter((s) => sessionIds.includes(s.id) && s.status !== 'archived');
    const byEnvironment = new Map<string, Session[]>();
    for (const session of sessions) {
      const environmentId = this.options.environmentId(session);
      if (environmentId === undefined) continue;
      byEnvironment.set(environmentId, [...(byEnvironment.get(environmentId) ?? []), session]);
    }
    await Promise.all(
      [...byEnvironment].map(async ([environmentId, inEnvironment]) => {
        const scan = await this.scan(environmentId);
        for (const session of inEnvironment) this.publish(session.id, this.serversOf(session, scan));
      }),
    );
  }

  private publish(sessionId: number, servers: Server[]): void {
    const listening = this.listeners.get(sessionId);
    if (!listening) return;
    if (JSON.stringify(this.latest.get(sessionId)) === JSON.stringify(servers)) return;
    this.latest.set(sessionId, servers);
    for (const listener of [...listening]) listener(servers);
  }

  private scan(environmentId: string): Promise<Scan> {
    const inFlight = this.scans.get(environmentId);
    if (inFlight) return inFlight;
    const call = this.options.call(environmentId);
    const scanning = call ? Promise.all([dockerContainers(call), listening(call)]).then(([containers, listeners]) => ({ containers, listeners })) : Promise.resolve({ containers: [], listeners: [] });
    const done: Promise<Scan> = scanning.finally(() => {
      if (this.scans.get(environmentId) === done) this.scans.delete(environmentId);
    });
    this.scans.set(environmentId, done);
    return done;
  }

  private serversOf(session: Session, { containers, listeners }: Scan): Server[] {
    const environmentId = this.options.environmentId(session);
    const others = this.options
      .sessions()
      .filter((s) => s.status !== 'archived' && this.options.environmentId(s) === environmentId)
      .map((s) => slashed(s.workingCopy.path));
    const root = slashed(session.workingCopy.path);
    const ownedBy = (path: string) => within(path, root) && !others.some((other) => other.length > root.length && within(other, root) && within(path, other));
    return [
      ...containers
        .filter((c) => c.places.some(ownedBy))
        .map((c): Server => ({ kind: 'container', key: `container:${c.id}`, id: c.id, name: c.name, image: c.image, ports: c.ports, ...(c.startedAt === undefined ? {} : { startedAt: c.startedAt }) })),
      ...listeners
        .filter((l) => ownedBy(l.cwd))
        .map((l): Server => ({ kind: 'local', key: `local:${l.pid}`, name: programName(l.command), pid: l.pid, command: l.command, ports: l.ports, ...(l.startedAt === undefined ? {} : { startedAt: l.startedAt }) })),
    ];
  }
}

function within(path: string, root: string): boolean {
  const normal = slashed(path);
  return normal === root || normal.startsWith(`${root}/`);
}

function programName(command: string): string {
  return baseName(command.split(' ')[0] ?? command) || command;
}

async function dockerContainers(call: BridgeCall): Promise<FoundContainer[]> {
  try {
    const ps = await exec(call, 'docker', ['ps', '-q', '--no-trunc'], DOCKER_TIMEOUT_MS);
    const ids = ps.exitCode === 0 ? ps.stdout.split('\n').map((id) => id.trim()).filter(Boolean) : [];
    if (!ids.length) return [];
    const inspect = await exec(call, 'docker', ['inspect', ...ids], DOCKER_TIMEOUT_MS);
    if (inspect.exitCode !== 0) return [];
    return (JSON.parse(inspect.stdout) as DockerInspect[]).filter((c) => c.State?.Running !== false).map(foundContainer);
  } catch {
    return [];
  }
}

function foundContainer(inspect: DockerInspect): FoundContainer {
  const composeDir = inspect.Config?.Labels?.[COMPOSE_WORKING_DIR];
  const binds = (inspect.Mounts ?? []).flatMap((m) => (m.Type === 'bind' && m.Source ? [m.Source] : []));
  const ports = Object.values(inspect.NetworkSettings?.Ports ?? {}).flatMap((bindings) => (bindings ?? []).map((b) => Number(b.HostPort)).filter((p) => Number.isInteger(p) && p > 0));
  const startedAt = inspect.State?.StartedAt ? Date.parse(inspect.State.StartedAt) : NaN;
  return {
    id: inspect.Id,
    name: inspect.Name.replace(/^\//, ''),
    image: inspect.Config?.Image ?? '',
    ports: [...new Set(ports)].sort((a, b) => a - b),
    ...(Number.isNaN(startedAt) ? {} : { startedAt }),
    places: [...(composeDir ? [composeDir] : []), ...binds],
  };
}

async function listening(call: BridgeCall): Promise<FoundListener[]> {
  try {
    const { listeners } = await call<{ listeners: FoundListener[] }>('listeners.list', LISTENERS_TIMEOUT_MS);
    return listeners;
  } catch {
    return [];
  }
}

async function stopServers(call: BridgeCall, servers: Server[]): Promise<void> {
  const containers = servers.flatMap((s) => (s.kind === 'container' ? [s.id] : []));
  const local = servers.flatMap((s) => (s.kind === 'local' ? [s.pid] : []));
  const stops: Promise<void>[] = local.map((pid) => call<unknown>('listeners.stop', LISTENER_STOP_TIMEOUT_MS, { pid }).then(() => undefined));
  if (containers.length) {
    stops.push(
      exec(call, 'docker', ['stop', ...containers], DOCKER_STOP_TIMEOUT_MS).then(({ exitCode, stderr }) => {
        if (exitCode !== 0) throw new Error(`docker stop failed: ${stderr.trim()}`);
      }),
    );
  }
  const failed = (await Promise.allSettled(stops)).flatMap((r) => (r.status === 'rejected' ? [r.reason as Error] : []));
  if (failed.length) throw new Error(failed.map((e) => e.message).join('\n'));
}
