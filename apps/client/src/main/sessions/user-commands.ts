import { USER_COMMAND_TIMEOUT_MINUTES, userCommandOutcomeText, type Session, type TranscriptItem, type UserCommandDelivery, type UserCommandItem, type UserCommandOutcome } from '../../shared/api';
import { UserError } from '../../shared/errors';
import type { Clock, TimerHandle } from '../clock';
import { CappedOutput } from './capped-output';
import type { PerSession } from './per-session';
import type { SessionStore } from './session-store';
import { runShell, type RunningShell, type ShellEnd, type ShellEnvironment, type ShellStopper } from './shell-command';
import type { Transcripts } from './transcripts';

const TIMEOUT_MS = USER_COMMAND_TIMEOUT_MINUTES * 60_000;

const OUTPUT_SHOWN_EVERY_MS = 500;

export class UserCommands {
  private readonly running: Map<number, Map<number, RunningShell>>;
  private quitting = false;

  constructor(
    private readonly deps: {
      clock: Clock;
      perSession: PerSession;
      store: Pick<SessionStore, 'has' | 'isDeleted' | 'get' | 'update'>;
      transcripts: Pick<Transcripts, 'of' | 'add' | 'replace'>;
      environmentOf: (session: Session) => ShellEnvironment;
      lastEnded: (id: number, end: ShellEnd) => void;
    },
  ) {
    this.running = deps.perSession.map();
  }

  isRunning(id: number): boolean {
    return this.running.has(id);
  }

  run(id: number, command: string): void {
    const { clock, store, transcripts } = this.deps;
    const session = store.get(id);
    const itemId = transcripts.of(id).value.length;
    transcripts.add(id, { kind: 'user-command', command, output: '' });
    const output = new CappedOutput();
    let showing: TimerHandle | undefined;
    let shownAt = -Infinity;
    const show = () => {
      showing = undefined;
      shownAt = clock.now();
      if (this.isKept(id)) transcripts.replace(id, { ...this.item(id, itemId), output: output.text });
    };
    const taking = (take: (chunk: Buffer) => void) => (chunk: Buffer) => {
      take(chunk);
      if (showing !== undefined) return;
      const wait = shownAt + OUTPUT_SHOWN_EVERY_MS - clock.now();
      if (wait > 0) showing = clock.setTimeout(show, wait);
      else show();
    };
    const shell = runShell(this.deps.environmentOf(session), { script: command, cwd: session.workingCopy.path, timeoutMs: TIMEOUT_MS, onStdout: taking(output.stream()), onStderr: taking(output.stream()) }, clock);
    const running = this.running.get(id) ?? new Map<number, RunningShell>();
    this.running.set(id, running.set(itemId, shell));
    this.countRunning(id);
    const settled = shell.ended.then((end) => {
      if (showing !== undefined) clock.clearTimeout(showing);
      running.delete(itemId);
      if (!this.isKept(id)) return;
      transcripts.replace(id, { ...this.item(id, itemId), output: output.text, ended: { outcome: this.quitting ? { kind: 'quit' } : outcomeOf(end), delivery: 'held' } });
      if (running.size === 0) this.running.delete(id);
      if (running.size === 0) this.deps.lastEnded(id, end);
      this.countRunning(id);
    });
    running.set(itemId, { ended: shell.ended, stop: (by) => shell.stop(by).then(() => settled) });
  }

  async stop(id: number, itemId: number): Promise<void> {
    const shell = this.running.get(id)?.get(itemId);
    if (!shell) throw new UserError('That command is not running.');
    await shell.stop('user');
  }

  async stopAll(id: number, by: ShellStopper): Promise<void> {
    await Promise.all([...(this.running.get(id)?.values() ?? [])].map((shell) => shell.stop(by)));
  }

  async shutdown(): Promise<void> {
    this.quitting = true;
    await Promise.all([...this.running.keys()].map((id) => this.stopAll(id, 'loom')));
  }

  hold(id: number, itemId: number, held: boolean): void {
    const { ended } = this.item(id, itemId);
    if (!ended) throw new UserError('That command is still running.');
    if (ended.delivery === 'sent') throw new UserError('The agent already has this result.');
    this.deliver(id, [itemId], held ? 'held' : 'excluded');
  }

  held(id: number): number[] {
    return this.deps.transcripts.of(id).value.flatMap((item) => (item.kind === 'user-command' && item.ended?.delivery === 'held' ? [item.id] : []));
  }

  deliver(id: number, itemIds: readonly number[], delivery: UserCommandDelivery): void {
    for (const itemId of itemIds) {
      const item = this.item(id, itemId);
      if (item.ended) this.deps.transcripts.replace(id, { ...item, ended: { ...item.ended, delivery } });
    }
  }

  promptOf(id: number, itemIds: readonly number[]): string {
    return userCommandsPrompt(itemIds.map((itemId) => this.item(id, itemId)));
  }

  private isKept(id: number): boolean {
    const { store } = this.deps;
    return store.has(id) && !store.isDeleted(id);
  }

  private countRunning(id: number): void {
    this.deps.store.update(id, { runningUserCommands: this.running.get(id)?.size });
  }

  private item(id: number, itemId: number): UserCommandItem {
    const item: TranscriptItem | undefined = this.deps.transcripts.of(id).value[itemId];
    if (item?.kind !== 'user-command') throw new Error('There is no such User command in this Session.');
    return item;
  }
}

function outcomeOf(end: ShellEnd): UserCommandOutcome {
  switch (end.kind) {
    case 'not-started':
      return { kind: 'failed', error: `it couldn't start: ${end.error}` };
    case 'cut-short':
      return { kind: 'failed', error: end.error };
    case 'stopped':
      return { kind: 'stopped' };
    default:
      return end;
  }
}

function userCommandsPrompt(items: readonly UserCommandItem[]): string {
  const intro = items.length === 1 ? 'The user ran this command themselves in your working copy, and shares its result' : 'The user ran these commands themselves in your working copy, and shares their results';
  const results = items.map(({ command, output, ended }) => {
    const outcome = ended ? ` (${userCommandOutcomeText(ended.outcome)})` : '';
    return `<user-command>\n$ ${command}\n<output>\n${output}${output && !output.endsWith('\n') ? '\n' : ''}</output>${outcome}\n</user-command>`;
  });
  return [`[Loom: ${intro}.]`, ...results].join('\n\n');
}
