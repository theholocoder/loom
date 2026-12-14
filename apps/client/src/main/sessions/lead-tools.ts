import { randomBytes } from 'node:crypto';
import { LEAD_ATTENTIONS, type ArchiveResult, type DiffFile, type DiffSummary, type Highlight, type LeadAction, type LeadAttention, type LeadReport, type Session, type TranscriptItem, type UnsavedWork } from '../../shared/api';
import { withoutUndefined } from '../../shared/objects';
import { samePath } from '../../shared/paths';
import type { EnvVariable } from '../agents/adapter';
import type { LeadAnswer, LeadCall } from '../environments/bridge-connection';
import { WorkingCopyDiff } from './diff';
import { turnsOf } from './highlight-check';
import { FETCH_TIMEOUT_MS } from './working-copies';

export const LEAD_CALL_TIMEOUT_MS = 4 * FETCH_TIMEOUT_MS;

const MAX_PAGE_TEXT = 8_000;

const MAX_LISTED_CHANGES = 50;

function erred(text: string): LeadAnswer {
  return { text, isError: true };
}

const NOT_A_LEAD = erred("Loom refused this call: its token names no Lead. Only a Lead's own agent can use a Lead's tools.");

const NO_SESSION_OF_TOKEN = erred('Loom refused this call: its token names no Session.');

const NO_SESSION_NAMED = erred('Loom refused this call: name the Session by its id, as list_sessions gives it.');

const notYours = (id: number) => erred(`Loom refused this call: Session ${id} isn't one of yours. You see and drive only the Sessions you started.`);

const UNCOMMITTED_WARNING = "Your working copy has uncommitted changes, which this Session's new branch doesn't have: commit them before you start a Session that needs them, or start it on lead.";

export type LeadsSessionBranch = 'new' | 'lead';

export interface LeadsSessionRequest {
  prompt: string;
  title: string;
  issue?: string;
  branch: LeadsSessionBranch;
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

export interface LeadToolsOptions {
  sessions: () => Iterable<Session>;
  runningLimit: () => number;
  start: (lead: Session, request: LeadsSessionRequest) => Promise<StartedSession>;
  transcript: (id: number) => Promise<TranscriptItem[]>;
  changes: (id: number) => Promise<DiffSummary>;
  openHighlights: (id: number) => Highlight[];
  send: (id: number, text: string) => Promise<MessageDelivery>;
  stop: (id: number) => Promise<void>;
  archive: (id: number) => Promise<ArchiveResult>;
  report: (leadId: number, report: LeadReport) => boolean;
  onAction: (action: LeadAction) => void;
  attachFile: (session: Session, args: Record<string, unknown>) => Promise<LeadAnswer>;
}

class Refusal extends Error {}

function summaryOf(session: Session) {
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

function answered(value: unknown): LeadAnswer {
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

function requestOf(args: unknown): LeadsSessionRequest {
  const given = argumentsOf(args);
  const prompt = optionalText(given.prompt, 'its prompt');
  const title = optionalText(given.title, 'its title');
  if (!prompt) throw new Refusal('give it a prompt: what it is to do.');
  if (!title) throw new Refusal('give it a title: the work in a few words.');
  const branch = optionalText(given.branch, 'its branch') ?? 'new';
  if (branch !== 'new' && branch !== 'lead') throw new Refusal(`its branch is new or lead, not "${branch}".`);
  const base = optionalText(given.base, 'its base');
  if (branch === 'lead' && base !== undefined) throw new Refusal('a Session on lead works on your branch: name no base.');
  const optional = { issue: issueOf(given.issue), base, agent: optionalText(given.agent, 'its Agent'), model: optionalText(given.model, 'its model'), effort: optionalText(given.effort, 'its Effort') };
  return { prompt, title, branch, ...withoutUndefined(optional) };
}

function reportOf(args: unknown): LeadReport {
  const given = argumentsOf(args);
  const attention = optionalText(given.attention, 'its attention');
  if (!LEAD_ATTENTIONS.includes(attention as LeadAttention)) throw new Refusal(`attention is none, update or needs, not "${attention ?? ''}".`);
  const note = optionalText(given.note, 'its note');
  if (!note) throw new Refusal('give it a note, the turn in one short line.');
  return { attention: attention as LeadAttention, note };
}

function sessionsCount(count: number): string {
  return count === 1 ? '1 of your Sessions is' : `${count} of your Sessions are`;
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

export class LeadTools {
  private readonly sessionOfToken = new Map<string, number>();
  private readonly tokenOfSession = new Map<number, string>();
  private readonly starting = new Map<number, LeadsSessionRequest[]>();

  constructor(private readonly options: LeadToolsOptions) {}

  /** What a Session's Loom MCP server is given to send Loom the calls it answers: a Lead's tools, and attach_file. */
  env(session: Pick<Session, 'id' | 'lead'>, bridgeAddress: string): EnvVariable[] {
    const stale = this.tokenOfSession.get(session.id);
    if (stale !== undefined) this.sessionOfToken.delete(stale);
    const token = randomBytes(16).toString('hex');
    this.sessionOfToken.set(token, session.id);
    this.tokenOfSession.set(session.id, token);
    return [
      { name: 'LOOM_BRIDGE_ADDRESS', value: bridgeAddress },
      { name: 'LOOM_SESSION_TOKEN', value: token },
      { name: 'LOOM_CALL_TIMEOUT_MS', value: String(LEAD_CALL_TIMEOUT_MS) },
      ...(session.lead ? [{ name: 'LOOM_LEAD', value: '1' }] : []),
    ];
  }

  async answer({ token, tool, arguments: args }: LeadCall): Promise<LeadAnswer> {
    const callerId = this.sessionOfToken.get(token);
    const caller = callerId === undefined ? undefined : this.sessionNamed(callerId);
    if (tool === 'attach_file') return caller ? this.options.attachFile(caller, argumentsOf(args)) : NO_SESSION_OF_TOKEN;
    if (!caller?.lead) return NOT_A_LEAD;
    const lead = caller;
    if (tool === 'list_sessions') return answered(this.sessionsOf(lead).map(summaryOf));
    if (tool === 'start_session') return this.startSession(lead, args);
    if (tool === 'report') return this.attempt('report on this turn', async () => this.report(lead, args));
    const sessionTool = this.sessionTools[tool];
    if (!sessionTool) return erred(`Loom has no Lead tool named ${tool}.`);
    const id = parsedWholeNumber(argumentsOf(args).session);
    if (id === undefined) return NO_SESSION_NAMED;
    const session = this.sessionNamed(id);
    if (session?.leadId !== lead.id) return notYours(id);
    return sessionTool(lead, session, argumentsOf(args));
  }

  private readonly sessionTools: Record<string, (lead: Session, session: Session, args: Record<string, unknown>) => Promise<LeadAnswer>> = {
    read_session: (_lead, session, args) => this.attempt('read this Session', () => this.readSession(session, args.before)),
    send_message: (lead, session, args) => this.attempt('send this message', () => this.sendMessage(lead, session, args.message)),
    stop_session: (lead, session) => this.attempt('stop this Session', () => this.stopSession(lead, session)),
    archive_session: (lead, session) => this.attempt('archive this Session', () => this.archiveSession(lead, session)),
  };

  private sessionsOf(lead: Session): Session[] {
    return [...this.options.sessions()].filter((session) => session.leadId === lead.id);
  }

  private sessionNamed(id: number): Session | undefined {
    return [...this.options.sessions()].find((session) => session.id === id);
  }

  private latest(session: Session): Session {
    return this.sessionNamed(session.id) ?? session;
  }

  private async attempt(what: string, act: () => Promise<LeadAnswer>): Promise<LeadAnswer> {
    try {
      return await act();
    } catch (error) {
      const why = (error as Error).message;
      return erred(error instanceof Refusal ? `Loom refused to ${what}: ${why}` : `Loom couldn't ${what}: ${why}`);
    }
  }

  private async readSession(session: Session, before: unknown): Promise<LeadAnswer> {
    const items = await this.options.transcript(session.id);
    if (before !== undefined && before !== null) {
      const from = parsedWholeNumber(before);
      if (from === undefined) throw new Refusal('before is a point in its conversation, as conversationBefore or a page gives it.');
      return answered({ id: session.id, ...pageOf(items, from) });
    }
    const changes = await this.options.changes(session.id).catch((error: unknown): DiffSummary => ({ available: false, reason: (error as Error).message }));
    const highlights = this.options.openHighlights(session.id).map(({ kind, text }) => ({ kind, text }));
    const lastMessage = lastTurnsMessage(items);
    const end = items.at(-1);
    return answered({
      ...summaryOf(this.latest(session)),
      ...(lastMessage !== undefined && { lastMessage }),
      highlights,
      changes: changesOf(changes),
      ...(end && { conversationBefore: end.id + 1 }),
    });
  }

  private async sendMessage(lead: Session, session: Session, message: unknown): Promise<LeadAnswer> {
    const text = optionalText(message, 'its message');
    if (!text) throw new Refusal('give it a message: what to tell the Session.');
    const delivery = await this.options.send(session.id, text);
    this.options.onAction({ kind: 'messaged', leadId: lead.id, sessionId: session.id });
    return answered({ ...summaryOf(this.latest(session)), message: delivery });
  }

  private async stopSession(lead: Session, session: Session): Promise<LeadAnswer> {
    await this.options.stop(session.id);
    this.options.onAction({ kind: 'stopped', leadId: lead.id, sessionId: session.id });
    return answered(summaryOf(this.latest(session)));
  }

  private async archiveSession(lead: Session, session: Session): Promise<LeadAnswer> {
    const result = await this.options.archive(session.id);
    if (!result.archived) throw new Refusal(`its worktree has ${unsavedText(result.unsavedWork)}, which archiving would lose. Commit or push what you need, or ask the user.`);
    this.options.onAction({ kind: 'archived', leadId: lead.id, sessionId: session.id });
    return answered(summaryOf(this.latest(session)));
  }

  private report(lead: Session, args: unknown): LeadAnswer {
    const report = reportOf(args);
    if (!this.options.report(lead.id, report)) throw new Refusal("it answers the user's message, which they always see in full. Just write your answer.");
    return answered(report);
  }

  private async startSession(lead: Session, args: unknown): Promise<LeadAnswer> {
    let request: LeadsSessionRequest | undefined;
    try {
      return await this.attempt('start this Session', async () => {
        request = requestOf(args);
        this.checkCanStart(lead, request);
        this.starting.set(lead.id, [...this.startingFor(lead), request]);
        const { session, uncommitted } = await this.options.start(lead, request);
        return answered({ ...summaryOf(session), ...(uncommitted && { warning: UNCOMMITTED_WARNING }) });
      });
    } finally {
      this.doneStarting(lead, request);
    }
  }

  private startingFor(lead: Session): LeadsSessionRequest[] {
    return this.starting.get(lead.id) ?? [];
  }

  private doneStarting(lead: Session, request: LeadsSessionRequest | undefined): void {
    const left = this.startingFor(lead).filter((started) => started !== request);
    if (left.length > 0) this.starting.set(lead.id, left);
    else this.starting.delete(lead.id);
  }

  private checkCanStart(lead: Session, request: LeadsSessionRequest): void {
    const working = this.sessionsOf(lead).filter((session) => session.status === 'working');
    const starting = this.startingFor(lead);
    const running = working.length + starting.length;
    if (running >= this.options.runningLimit()) throw new Refusal(`${sessionsCount(running)} running, as many as Settings allow at once. Start it once one of them is done.`);
    if (request.branch !== 'lead') return;
    const there = working.find((session) => samePath(session.workingCopy.path, lead.workingCopy.path));
    if (there) throw new Refusal(`your Session ${there.id} (“${there.title}”) is Working in your working copy. Start it on a new branch, or once that one is done.`);
    const startingThere = starting.find((started) => started.branch === 'lead');
    if (startingThere) throw new Refusal(`your Session “${startingThere.title}” is starting in your working copy. Start it on a new branch, or once that one is done.`);
  }
}
