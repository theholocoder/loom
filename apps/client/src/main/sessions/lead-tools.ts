import { randomBytes } from 'node:crypto';
import type { Session } from '../../shared/api';
import { withoutUndefined } from '../../shared/objects';
import { samePath } from '../../shared/paths';
import type { EnvVariable } from '../agents/adapter';
import type { LeadAnswer, LeadCall } from '../environments/bridge-connection';

function erred(text: string): LeadAnswer {
  return { text, isError: true };
}

const NOT_A_LEAD = erred("Loom refused this call: its token names no Lead. Only a Lead's own agent can use a Lead's tools.");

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

export interface LeadToolsOptions {
  sessions: () => Iterable<Session>;
  runningLimit: () => number;
  start: (lead: Session, request: LeadsSessionRequest) => Promise<StartedSession>;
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

function optionalText(value: unknown, what: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new Refusal(`${what} must be text.`);
  return value.trim() || undefined;
}

function issueOf(value: unknown): string | undefined {
  return typeof value === 'number' ? String(value) : optionalText(value, 'its issue');
}

function requestOf(args: unknown): LeadsSessionRequest {
  const given = typeof args === 'object' && args !== null ? (args as Record<string, unknown>) : {};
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

function sessionsCount(count: number): string {
  return count === 1 ? '1 of your Sessions is' : `${count} of your Sessions are`;
}

export class LeadTools {
  private readonly leadOfToken = new Map<string, number>();
  private readonly tokenOfLead = new Map<number, string>();
  private readonly starting = new Map<number, Promise<unknown>>();

  constructor(private readonly options: LeadToolsOptions) {}

  env(leadId: number, bridgeAddress: string): EnvVariable[] {
    const stale = this.tokenOfLead.get(leadId);
    if (stale !== undefined) this.leadOfToken.delete(stale);
    const token = randomBytes(16).toString('hex');
    this.leadOfToken.set(token, leadId);
    this.tokenOfLead.set(leadId, token);
    return [
      { name: 'LOOM_BRIDGE_ADDRESS', value: bridgeAddress },
      { name: 'LOOM_LEAD_TOKEN', value: token },
    ];
  }

  async answer({ token, tool, arguments: args }: LeadCall): Promise<LeadAnswer> {
    const leadId = this.leadOfToken.get(token);
    const lead = this.lead(leadId);
    if (!lead) return NOT_A_LEAD;
    if (tool === 'list_sessions') return answered(this.sessionsOf(lead).map(summaryOf));
    if (tool === 'start_session') return this.inTurn(lead.id, () => this.startSession(lead.id, args));
    return erred(`Loom has no Lead tool named ${tool}.`);
  }

  private lead(leadId: number | undefined): Session | undefined {
    return [...this.options.sessions()].find((session) => session.id === leadId && session.lead);
  }

  private sessionsOf(lead: Session): Session[] {
    return [...this.options.sessions()].filter((session) => session.leadId === lead.id);
  }

  private inTurn<T>(leadId: number, run: () => Promise<T>): Promise<T> {
    const ran = (this.starting.get(leadId) ?? Promise.resolve()).then(run, run);
    const forget = (): void => {
      if (this.starting.get(leadId) === settled) this.starting.delete(leadId);
    };
    const settled: Promise<void> = ran.then(forget, forget);
    this.starting.set(leadId, settled);
    return ran;
  }

  private async startSession(leadId: number, args: unknown): Promise<LeadAnswer> {
    const lead = this.lead(leadId);
    if (!lead) return NOT_A_LEAD;
    try {
      const request = requestOf(args);
      this.checkCanStart(lead, request);
      const { session, uncommitted } = await this.options.start(lead, request);
      return answered({ ...summaryOf(session), ...(uncommitted && { warning: UNCOMMITTED_WARNING }) });
    } catch (error) {
      const why = (error as Error).message;
      return erred(error instanceof Refusal ? `Loom refused to start this Session: ${why}` : `Loom couldn't start this Session: ${why}`);
    }
  }

  private checkCanStart(lead: Session, request: LeadsSessionRequest): void {
    const working = this.sessionsOf(lead).filter((session) => session.status === 'working');
    const limit = this.options.runningLimit();
    if (working.length >= limit) throw new Refusal(`${sessionsCount(working.length)} running, as many as Settings allow at once. Start it once one of them is done.`);
    if (request.branch !== 'lead') return;
    const there = working.find((session) => samePath(session.workingCopy.path, lead.workingCopy.path));
    if (there) throw new Refusal(`your Session ${there.id} (“${there.title}”) is Working in your working copy. Start it on a new branch, or once that one is done.`);
  }
}
