import { randomBytes } from 'node:crypto';
import { REPORT_ATTENTIONS, withoutGitDetails, type ArchiveResult, type DiffFile, type DiffSummary, type NestedSessionAction, type ReportAttention, type DelegationReport, type Session, type TranscriptItem, type UnsavedWork } from '../../shared/api';
import { withoutUndefined } from '../../shared/objects';
import { samePath } from '../../shared/paths';
import type { EnvVariable } from '../agents/adapter';
import type { ToolAnswer, ToolCall } from '../environments/bridge-connection';
import { WorkingCopyDiff } from './diff';
import { turnsOf } from './turn-digest';
import { FETCH_TIMEOUT_MS } from './working-copies';

export const TOOL_CALL_TIMEOUT_MS = 4 * FETCH_TIMEOUT_MS;

const MAX_PAGE_TEXT = 8_000;

const MAX_LISTED_CHANGES = 50;

function erred(text: string): ToolAnswer {
  return { text, isError: true };
}

const NESTED_SESSIONS_OFF = erred('Loom refused this call: Nested sessions are turned off in Settings.');

const NO_SESSION_OF_TOKEN = erred('Loom refused this call: its token names no Session.');

const NO_SESSION_NAMED = erred('Loom refused this call: name the Session by its id, as list_sessions gives it.');

const notYours = (id: number) => erred(`Loom refused this call: Session ${id} isn't one of your Nested sessions. You see and drive only the Nested sessions you started, never the Session that started you, its other Nested sessions or theirs.`);

const UNCOMMITTED_WARNING = "Your working copy has uncommitted changes, which this Session's new branch doesn't have: commit them before you start a Nested session that needs them, or start it here.";

export type NestedSessionBranch = 'new' | 'here';

export interface NestedSessionRequest {
  prompt: string;
  title: string;
  issue?: string;
  branch: NestedSessionBranch;
  base?: string;
  agent?: string;
  model?: string;
  effort?: string;
}

export interface StartedSession {
  session: Session;
  uncommitted: boolean;
}

export type MessageDelivery = 'sent' | 'queued';

export interface NestedSessionToolsOptions {
  sessions: () => Iterable<Session>;
  on: () => boolean;
  browserOn: () => boolean;
  hasNoGit: (projectId: number) => boolean;
  start: (parent: Session, request: NestedSessionRequest) => Promise<StartedSession>;
  transcript: (id: number) => Promise<TranscriptItem[]>;
  changes: (id: number) => Promise<DiffSummary>;
  send: (id: number, text: string) => Promise<MessageDelivery>;
  stop: (id: number) => Promise<void>;
  archive: (id: number) => Promise<ArchiveResult>;
  report: (id: number, report: DelegationReport) => boolean;
  onAction: (action: NestedSessionAction) => void;
  toolsOfAnySession: Record<string, (session: Session, args: Record<string, unknown>) => Promise<ToolAnswer>>;
}

class Refusal extends Error {}

function detailsOf(session: Session) {
  return {
    id: session.id,
    title: session.title,
    status: session.status,
    ...(session.waitingReason && { waitingReason: session.waitingReason }),
    ...(session.branch && { branch: session.branch }),
    ...(session.issue && { issue: session.issue.url }),
    ...(session.mergeRequest && { mergeRequest: session.mergeRequest.url, mergeRequestState: session.mergeRequestState }),
  };
}

function answered(value: unknown): ToolAnswer {
  return { text: JSON.stringify(value), isError: false };
}

function argumentsOf(args: unknown): Record<string, unknown> {
  return typeof args === 'object' && args !== null ? (args as Record<string, unknown>) : {};
}

function optionalText(value: unknown, what: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new Refusal(`${what} must be text.`);
  return value.trim() || undefined;
}

function parsedWholeNumber(value: unknown): number | undefined {
  const number = typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value) : value;
  return typeof number === 'number' && Number.isSafeInteger(number) && number >= 0 ? number : undefined;
}

function issueOf(value: unknown): string | undefined {
  return typeof value === 'number' ? String(value) : optionalText(value, 'its issue');
}

function requestOf(args: unknown): NestedSessionRequest {
  const given = argumentsOf(args);
  const prompt = optionalText(given.prompt, 'its prompt');
  const title = optionalText(given.title, 'its title');
  if (!prompt) throw new Refusal('give it a prompt: what it is to do.');
  if (!title) throw new Refusal('give it a title: the work in a few words.');
  const branch = optionalText(given.branch, 'its branch') ?? 'new';
  if (branch !== 'new' && branch !== 'here') throw new Refusal(`its branch is new or here, not "${branch}".`);
  const base = optionalText(given.base, 'its base');
  if (branch === 'here' && base !== undefined) throw new Refusal('a Nested session started here works on your branch: name no base.');
  const optional = { issue: issueOf(given.issue), base, agent: optionalText(given.agent, 'its Agent'), model: optionalText(given.model, 'its model'), effort: optionalText(given.effort, 'its Effort') };
  return { prompt, title, branch, ...withoutUndefined(optional) };
}

function reportOf(args: unknown): DelegationReport {
  const given = argumentsOf(args);
  const attention = optionalText(given.attention, 'its attention');
  if (!REPORT_ATTENTIONS.includes(attention as ReportAttention)) throw new Refusal(`attention is none, update or needs, not "${attention ?? ''}".`);
  const note = optionalText(given.note, 'its note');
  if (!note) throw new Refusal('give it a note, the turn in one short line.');
  return { attention: attention as ReportAttention, note };
}

function lastTurnsMessage(items: TranscriptItem[]): string | undefined {
  const lastTurn = items.slice(items.findLastIndex((item) => item.kind === 'user'));
  return lastTurn.findLast((item): item is Extract<TranscriptItem, { kind: 'agent' }> => item.kind === 'agent' && item.text.trim() !== '')?.text;
}

function changeOf({ path, status, added, removed, binary }: DiffFile): string {
  const counts = binary ? 'binary' : `+${added} -${removed}`;
  return `${path} ${counts}${status === 'committed' ? '' : ` (${status})`}`;
}

function changesOf(summary: DiffSummary) {
  if (!summary.available) return { unavailable: summary.reason };
  const listed = summary.files.slice(0, MAX_LISTED_CHANGES).map(changeOf);
  const unlisted = summary.files.length - listed.length;
  return { base: summary.base, ...WorkingCopyDiff.stat(summary.files), list: listed, ...(unlisted > 0 && { unlisted }) };
}

function pageOf(items: TranscriptItem[], before: number) {
  const turns = turnsOf(items, -1).filter((turn) => turn.itemId < before);
  const page: string[] = [];
  let size = 0;
  let first = turns.length;
  while (first > 0) {
    const text = turns[first - 1]!.lines.join('\n');
    if (page.length > 0 && size + text.length > MAX_PAGE_TEXT) break;
    page.unshift(text);
    size += text.length;
    first--;
  }
  return { turns: page, ...(first > 0 && { before: turns[first]!.itemId }) };
}

function unsavedText({ uncommitted, unpushedCommits }: UnsavedWork): string {
  const commits = unpushedCommits === 1 ? '1 commit on no remote' : `${unpushedCommits} commits on no remote`;
  return [uncommitted && 'uncommitted changes', unpushedCommits > 0 && commits].filter(Boolean).join(' and ');
}

export class NestedSessionTools {
  private readonly sessionOfToken = new Map<string, number>();
  private readonly tokenOfSession = new Map<number, string>();
  private readonly starting = new Map<number, NestedSessionRequest[]>();

  constructor(private readonly options: NestedSessionToolsOptions) {}

  env(session: Pick<Session, 'id'>, bridgeAddress: string): EnvVariable[] {
    const stale = this.tokenOfSession.get(session.id);
    if (stale !== undefined) this.sessionOfToken.delete(stale);
    const token = randomBytes(16).toString('hex');
    this.sessionOfToken.set(token, session.id);
    this.tokenOfSession.set(session.id, token);
    return [
      { name: 'LOOM_BRIDGE_ADDRESS', value: bridgeAddress },
      { name: 'LOOM_SESSION_TOKEN', value: token },
      { name: 'LOOM_CALL_TIMEOUT_MS', value: String(TOOL_CALL_TIMEOUT_MS) },
      ...(this.options.on() ? [{ name: 'LOOM_NESTED_SESSIONS', value: '1' }] : []),
      ...(this.options.browserOn() ? [{ name: 'LOOM_BROWSER', value: '1' }] : []),
    ];
  }

  async answer({ token, tool, arguments: args }: ToolCall): Promise<ToolAnswer> {
    const callerId = this.sessionOfToken.get(token);
    const caller = callerId === undefined ? undefined : this.sessionNamed(callerId);
    if (!caller) return NO_SESSION_OF_TOKEN;
    const toolOfAnySession = this.options.toolsOfAnySession[tool];
    if (toolOfAnySession) return toolOfAnySession(caller, argumentsOf(args));
    if (!this.options.on()) return NESTED_SESSIONS_OFF;
    if (tool === 'list_sessions') return answered(this.nestedSessionsOf(caller).map((session) => this.summaryOf(session)));
    if (tool === 'start_session') return this.startSession(caller, args);
    if (tool === 'report') return this.attempt('report on this turn', async () => this.report(caller, args));
    const sessionTool = this.sessionTools[tool];
    if (!sessionTool) return erred(`Loom has no tool named ${tool}.`);
    const id = parsedWholeNumber(argumentsOf(args).session);
    if (id === undefined) return NO_SESSION_NAMED;
    const session = this.sessionNamed(id);
    if (session?.parentId !== caller.id) return notYours(id);
    return sessionTool(caller, session, argumentsOf(args));
  }

  private readonly sessionTools: Record<string, (parent: Session, session: Session, args: Record<string, unknown>) => Promise<ToolAnswer>> = {
    read_session: (_parent, session, args) => this.attempt('read this Session', () => this.readSession(session, args.before)),
    send_message: (parent, session, args) => this.attempt('send this message', () => this.sendMessage(parent, session, args.message)),
    stop_session: (parent, session) => this.attempt('stop this Session', () => this.stopSession(parent, session)),
    archive_session: (parent, session) => this.attempt('archive this Session', () => this.archiveSession(parent, session)),
  };

  private nestedSessionsOf(parent: Session): Session[] {
    return [...this.options.sessions()].filter((session) => session.parentId === parent.id);
  }

  private sessionNamed(id: number): Session | undefined {
    return [...this.options.sessions()].find((session) => session.id === id);
  }

  private latest(session: Session): Session {
    return this.sessionNamed(session.id) ?? session;
  }

  private async attempt(what: string, act: () => Promise<ToolAnswer>): Promise<ToolAnswer> {
    try {
      return await act();
    } catch (error) {
      const why = (error as Error).message;
      return erred(error instanceof Refusal ? `Loom refused to ${what}: ${why}` : `Loom couldn't ${what}: ${why}`);
    }
  }

  private async readSession(session: Session, before: unknown): Promise<ToolAnswer> {
    const items = await this.options.transcript(session.id);
    if (before !== undefined && before !== null) {
      const from = parsedWholeNumber(before);
      if (from === undefined) throw new Refusal('before is a point in its conversation, as conversationBefore or a page gives it.');
      return answered({ id: session.id, ...pageOf(items, from) });
    }
    const changes = await this.options.changes(session.id).catch((error: unknown): DiffSummary => ({ available: false, reason: (error as Error).message }));
    const lastMessage = lastTurnsMessage(items);
    const end = items.at(-1);
    return answered({
      ...this.summaryOf(this.latest(session)),
      ...(lastMessage !== undefined && { lastMessage }),
      changes: changesOf(changes),
      ...(end && { conversationBefore: end.id + 1 }),
    });
  }

  private async sendMessage(parent: Session, session: Session, message: unknown): Promise<ToolAnswer> {
    const text = optionalText(message, 'its message');
    if (!text) throw new Refusal('give it a message: what to tell the Session.');
    const delivery = await this.options.send(session.id, text);
    this.options.onAction({ kind: 'messaged', parentId: parent.id, sessionId: session.id });
    return answered({ ...this.summaryOf(this.latest(session)), message: delivery });
  }

  private async stopSession(parent: Session, session: Session): Promise<ToolAnswer> {
    await this.options.stop(session.id);
    this.options.onAction({ kind: 'stopped', parentId: parent.id, sessionId: session.id });
    return answered(this.summaryOf(this.latest(session)));
  }

  private async archiveSession(parent: Session, session: Session): Promise<ToolAnswer> {
    const result = await this.options.archive(session.id);
    if (!result.archived) throw new Refusal(`its worktree has ${unsavedText(result.unsavedWork)}, which archiving would lose. Commit or push what you need, or ask the user.`);
    this.options.onAction({ kind: 'archived', parentId: parent.id, sessionId: session.id });
    return answered(this.summaryOf(this.latest(session)));
  }

  private report(parent: Session, args: unknown): ToolAnswer {
    const report = reportOf(args);
    if (!this.options.report(parent.id, report)) throw new Refusal('no message started it. Just write your answer.');
    return answered(report);
  }

  private async startSession(parent: Session, args: unknown): Promise<ToolAnswer> {
    let request: NestedSessionRequest | undefined;
    try {
      return await this.attempt('start this Session', async () => {
        request = requestOf(args);
        this.checkCanStart(parent, request);
        this.starting.set(parent.id, [...this.startingFor(parent), request]);
        const { session, uncommitted } = await this.options.start(parent, request);
        return answered({ ...this.summaryOf(session), ...(uncommitted && { warning: UNCOMMITTED_WARNING }) });
      });
    } finally {
      this.doneStarting(parent, request);
    }
  }

  private summaryOf(session: Session) {
    return detailsOf(this.options.hasNoGit(session.projectId) ? withoutGitDetails(session) : session);
  }

  private startingFor(parent: Session): NestedSessionRequest[] {
    return this.starting.get(parent.id) ?? [];
  }

  private doneStarting(parent: Session, request: NestedSessionRequest | undefined): void {
    const left = this.startingFor(parent).filter((started) => started !== request);
    if (left.length > 0) this.starting.set(parent.id, left);
    else this.starting.delete(parent.id);
  }

  private checkCanStart(parent: Session, request: NestedSessionRequest): void {
    if (request.branch !== 'here') return;
    const instead = this.options.hasNoGit(parent.projectId) ? 'Start it once that one is done.' : 'Start it on a new branch, or once that one is done.';
    const there = this.nestedSessionsOf(parent).find((session) => session.status === 'working' && samePath(session.workingCopy.path, parent.workingCopy.path));
    if (there) throw new Refusal(`your Nested session ${there.id} (“${there.title}”) is Working in your working copy. ${instead}`);
    const startingThere = this.startingFor(parent).find((started) => started.branch === 'here');
    if (startingThere) throw new Refusal(`your Nested session “${startingThere.title}” is starting in your working copy. ${instead}`);
  }
}
