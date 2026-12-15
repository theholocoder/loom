import { UserError } from '../../shared/errors';
import type { Channel, ChannelParams } from '../environments/channel';
import { SETTING_UP } from './session-setup';
import { awaitsWorktree, TERMINAL_REPLAY_BYTES, type Session, type TerminalInfo, type TerminalOutput, type TerminalSize } from '../../shared/api';

export interface TerminalEnvironment {
  label: string;
  /** The bridge's OS, once connected: terminals need a pseudo-terminal, which native Windows lacks. */
  os(): string | undefined;
  ready(): Promise<void>;
  openChannel(params: ChannelParams): Promise<Channel>;
}

export interface TerminalsOptions {
  session(id: number): Session | undefined;
  environment(session: Session): TerminalEnvironment | undefined;
  onChange?(sessionId: number): void;
}

interface RunningTerminal {
  info: TerminalInfo;
  channel: Channel;
  replay: Buffer[];
  replayBytes: number;
  listeners: Set<(output: TerminalOutput) => void>;
  pending: number;
}

export class Terminals {
  private nextId = 1;
  private running = new Map<number, RunningTerminal>();
  private opened = new Map<number, number>();
  private listListeners = new Map<number, Set<(list: TerminalInfo[]) => void>>();

  constructor(private readonly options: TerminalsOptions) {}

  async open({ sessionId, ...size }: { sessionId: number } & TerminalSize): Promise<TerminalInfo> {
    const session = this.options.session(sessionId);
    if (!session) throw new Error(`unknown Session ${sessionId}`);
    if (session.status === 'archived') throw new UserError('The Session is archived, so it has no terminal.');
    if (session.worktreeMissing) throw new UserError("The Session's worktree is missing, so a terminal can't open in it.");
    if (awaitsWorktree(session)) throw new UserError(SETTING_UP);
    const pty = cells(size);
    const environment = this.options.environment(session);
    if (!environment) throw new Error(`unknown Environment for Session ${sessionId}`);
    await environment.ready();
    if (environment.os() === 'windows') throw new UserError(`Terminals need a Unix or WSL Environment; ${environment.label} is native Windows.`);
    const channel = await environment.openChannel({ command: '', cwd: session.workingCopy.path, pty });

    const number = (this.opened.get(sessionId) ?? 0) + 1;
    this.opened.set(sessionId, number);
    const terminal: RunningTerminal = {
      info: { id: this.nextId++, sessionId, title: `Terminal ${number}` },
      channel,
      replay: [],
      replayBytes: 0,
      listeners: new Set(),
      pending: 0,
    };
    this.running.set(terminal.info.id, terminal);
    channel.listen(
      {
        onData: (data) => this.received(terminal, data),
        onExit: () => {
          this.running.delete(terminal.info.id);
          this.listChanged(sessionId);
        },
      },
      { manualAck: true },
    );
    this.listChanged(sessionId);
    return terminal.info;
  }

  write(id: number, data: string): Promise<void> {
    return this.get(id).channel.write(data);
  }

  resize(id: number, size: TerminalSize): Promise<void> {
    return this.get(id).channel.resize(cells(size));
  }

  ack(id: number, bytes: number): void {
    const terminal = this.running.get(id);
    if (!terminal) return;
    const acknowledged = Math.min(Math.max(0, bytes), terminal.pending);
    terminal.pending -= acknowledged;
    terminal.channel.acknowledge(acknowledged);
  }

  async close(id: number): Promise<void> {
    const terminal = this.running.get(id);
    if (!terminal) return;
    this.running.delete(id);
    this.listChanged(terminal.info.sessionId);
    await terminal.channel.kill().catch(() => {});
  }

  ended(id: number): boolean {
    return id < this.nextId && !this.running.has(id);
  }

  sessionsChanged(sessions: Session[]): void {
    const live = new Set(sessions.filter((s) => s.status !== 'archived').map((s) => s.id));
    for (const terminal of [...this.running.values()]) {
      if (!live.has(terminal.info.sessionId)) void this.close(terminal.info.id);
    }
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.running.keys()].map((id) => this.close(id)));
  }

  subscribeList(sessionId: number, listener: (list: TerminalInfo[]) => void): () => void {
    let listeners = this.listListeners.get(sessionId);
    if (!listeners) this.listListeners.set(sessionId, (listeners = new Set()));
    listeners.add(listener);
    listener(this.list(sessionId));
    return () => {
      listeners.delete(listener);
      if (!listeners.size) this.listListeners.delete(sessionId);
    };
  }

  subscribeOutput(id: number, listener: (output: TerminalOutput) => void): () => void {
    const terminal = this.running.get(id);
    if (!terminal) {
      listener({ data: new Uint8Array() });
      return () => {};
    }
    terminal.listeners.add(listener);
    listener({ data: Buffer.concat(terminal.replay), replay: true });
    return () => {
      terminal.listeners.delete(listener);
      // With nobody left to show it, the shell must not be held back.
      if (!terminal.listeners.size) this.ack(id, terminal.pending);
    };
  }

  private received(terminal: RunningTerminal, data: Buffer): void {
    terminal.replay.push(data);
    terminal.replayBytes += data.length;
    while (terminal.replayBytes - terminal.replay[0]!.length >= TERMINAL_REPLAY_BYTES) {
      terminal.replayBytes -= terminal.replay.shift()!.length;
    }
    if (!terminal.listeners.size) {
      terminal.channel.acknowledge(data.length);
      return;
    }
    terminal.pending += data.length;
    for (const listener of [...terminal.listeners]) listener({ data });
  }

  private get(id: number): RunningTerminal {
    const terminal = this.running.get(id);
    if (!terminal) throw new Error(`no open terminal ${id}`);
    return terminal;
  }

  private list(sessionId: number): TerminalInfo[] {
    return [...this.running.values()].filter((t) => t.info.sessionId === sessionId).map((t) => t.info);
  }

  private listChanged(sessionId: number): void {
    this.options.onChange?.(sessionId);
    const listeners = this.listListeners.get(sessionId);
    if (!listeners) return;
    const list = this.list(sessionId);
    for (const listener of [...listeners]) listener(list);
  }
}

function cells({ cols, rows }: TerminalSize): TerminalSize {
  if (!(cols >= 1 && rows >= 1)) throw new Error('A terminal needs at least one column and one row.');
  return { cols: Math.floor(cols), rows: Math.floor(rows) };
}
