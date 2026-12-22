import { UserError, isExpected } from '../../shared/errors';
import type { Server, Session } from '../../shared/api';
import { baseName, slashed, within } from '../../shared/paths';
import type { Clock, TimerHandle } from '../clock';
import { exec, type BridgeCall } from '../environments/exec';

export const SERVERS_POLL_MS = 10_000;

const DOCKER_TIMEOUT_MS = 10_000;
const DOCKER_STOP_TIMEOUT_MS = 60_000;
const LISTENERS_TIMEOUT_MS = 10_000;
const LISTENER_STOP_TIMEOUT_MS = 30_000;
const COMPOSE_WORKING_DIR = 'com.docker.compose.project.working_dir';
const COMPOSE_SERVICE = 'com.docker.compose.service';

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
  service?: string;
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
  private readonly subscribers = new Map<number, Set<(servers: Server[]) => void>>();
  private readonly latest = new Map<number, Server[]>();
  private readonly scans = new Map<string, Promise<Scan>>();
  private readonly generations = new Map<string, number>();
  private timer: TimerHandle | undefined;
  private stopped = false;

  constructor(private readonly options: ServersOptions) {}

  subscribe(sessionId: number, subscriber: (servers: Server[]) => void): () => void {
    let subscribed = this.subscribers.get(sessionId);
    if (!subscribed) this.subscribers.set(sessionId, (subscribed = new Set()));
    subscribed.add(subscriber);
    subscriber(this.latest.get(sessionId) ?? []);
    void this.refresh([sessionId]);
    this.schedule();
    return () => {
      subscribed.delete(subscriber);
      if (subscribed.size) return;
      this.subscribers.delete(sessionId);
      this.latest.delete(sessionId);
    };
  }

  async list(sessionId: number): Promise<Server[]> {
    const { session, environmentId } = this.placeOf(sessionId);
    return environmentId === undefined ? [] : this.serversOf(session, await this.scan(environmentId));
  }

  async stop(sessionId: number, keys: string[]): Promise<void> {
    const { session, environmentId } = this.placeOf(sessionId);
    if (environmentId === undefined) return;
    this.scans.delete(environmentId);
    const scan = await this.scan(environmentId);
    const own = this.serversOf(session, scan);
    const chosen = keys.flatMap((key) => {
      const server = own.find((s) => s.key === key);
      if (server) return [server];
      if (scanned(scan).includes(key)) throw new UserError(`${key} isn't one of this Session's servers.`);
      return [];
    });
    await this.stopIn(environmentId, chosen);
  }

  worktreeServers(sessionId: number): Promise<Server[]> {
    return this.options.worktreeGoesOnClose(sessionId) ? this.list(sessionId) : Promise.resolve([]);
  }

  async stopWorktreeServers(sessionId: number): Promise<void> {
    const servers = await this.worktreeServers(sessionId);
    const { environmentId } = this.placeOf(sessionId);
    if (servers.length && environmentId !== undefined) await this.stopIn(environmentId, servers);
  }

  close(): void {
    this.stopped = true;
    if (this.timer !== undefined) this.options.clock.clearTimeout(this.timer);
    this.timer = undefined;
  }

  private placeOf(sessionId: number): { session: Session; environmentId: string | undefined } {
    const session = this.options.sessions().find((s) => s.id === sessionId);
    if (!session) throw new Error(`unknown Session ${sessionId}`);
    return { session, environmentId: this.options.environmentId(session) };
  }

  private async stopIn(environmentId: string, servers: Server[]): Promise<void> {
    const call = this.options.call(environmentId);
    if (!call) throw new UserError('The Environment is not connected.');
    try {
      await stopServers(call, servers);
    } finally {
      this.generations.set(environmentId, (this.generations.get(environmentId) ?? 0) + 1);
      this.scans.delete(environmentId);
      await this.refresh(this.watchedIn(environmentId));
    }
  }

  private schedule(): void {
    if (this.stopped || this.timer !== undefined || !this.subscribers.size) return;
    this.timer = this.options.clock.setTimeout(() => {
      this.timer = undefined;
      if (this.options.focused()) void this.refresh([...this.subscribers.keys()]).finally(() => this.schedule());
      else this.schedule();
    }, SERVERS_POLL_MS);
  }

  private watchedIn(environmentId: string): number[] {
    return this.options
      .sessions()
      .filter((s) => this.subscribers.has(s.id) && this.options.environmentId(s) === environmentId)
      .map((s) => s.id);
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
        const generation = this.generations.get(environmentId);
        const scan = await this.scan(environmentId);
        if (this.generations.get(environmentId) !== generation) return;
        for (const session of inEnvironment) this.publish(session.id, this.serversOf(session, scan));
      }),
    );
  }

  private publish(sessionId: number, servers: Server[]): void {
    const subscribed = this.subscribers.get(sessionId);
    if (!subscribed) return;
    if (JSON.stringify(this.latest.get(sessionId)) === JSON.stringify(servers)) return;
    this.latest.set(sessionId, servers);
    for (const subscriber of [...subscribed]) subscriber(servers);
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

  private serversOf(session: Session, scan: Scan): Server[] {
    const environmentId = this.options.environmentId(session);
    const others = this.options
      .sessions()
      .filter((s) => s.status !== 'archived' && this.options.environmentId(s) === environmentId)
      .map((s) => slashed(s.workingCopy.path));
    const root = slashed(session.workingCopy.path);
    const ownedBy = (path: string) => within(path, root) && !others.some((other) => other.length > root.length && within(other, root) && within(path, other));
    return [
      ...scan.containers.filter((c) => c.places.some(ownedBy)).map(containerServer),
      ...scan.listeners.filter((l) => ownedBy(l.cwd)).map(localServer),
    ];
  }
}

function containerServer(c: FoundContainer): Server {
  return { kind: 'container', key: containerKey(c), id: c.id, name: c.name, ...(c.service ? { service: c.service } : {}), image: c.image, ports: c.ports, ...withStartedAt(c.startedAt) };
}

function localServer(l: FoundListener): Server {
  return { kind: 'local', key: localKey(l), name: programName(l.command), pid: l.pid, command: l.command, ports: l.ports, ...withStartedAt(l.startedAt) };
}

function containerKey(c: FoundContainer): string {
  return `container:${c.id}`;
}

function localKey(l: FoundListener): string {
  return `local:${l.pid}`;
}

function scanned(scan: Scan): string[] {
  return [...scan.containers.map(containerKey), ...scan.listeners.map(localKey)];
}

function withStartedAt(startedAt: number | undefined): { startedAt?: number } {
  return startedAt === undefined ? {} : { startedAt };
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
    if (!inspect.stdout.trimStart().startsWith('[')) return [];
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
    service: inspect.Config?.Labels?.[COMPOSE_SERVICE],
    image: inspect.Config?.Image ?? '',
    ports: [...new Set(ports)].sort((a, b) => a - b),
    ...withStartedAt(Number.isNaN(startedAt) ? undefined : startedAt),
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
  if (failed.length) throw new Error(failed.map((e) => e.message).join('\n'), { cause: failed.find((e) => !isExpected(e)) ?? failed[0] });
}
