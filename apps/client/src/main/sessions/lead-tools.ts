import { randomBytes } from 'node:crypto';
import type { Session } from '../../shared/api';
import type { EnvVariable } from '../agents/adapter';
import type { LeadAnswer, LeadCall } from '../environments/bridge-connection';

const NOT_A_LEAD: LeadAnswer = { text: "Loom refused this call: its token names no Lead. Only a Lead's own agent can use a Lead's tools.", isError: true };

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

export class LeadTools {
  private readonly leadOfToken = new Map<string, number>();
  private readonly tokenOfLead = new Map<number, string>();

  constructor(private readonly sessions: () => Iterable<Session>) {}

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

  answer({ token, tool }: LeadCall): LeadAnswer {
    const leadId = this.leadOfToken.get(token);
    const sessions = [...this.sessions()];
    const lead = sessions.find((session) => session.id === leadId && session.lead);
    if (!lead) return NOT_A_LEAD;
    if (tool === 'list_sessions') return { text: JSON.stringify(sessions.filter((session) => session.leadId === lead.id).map(summaryOf)), isError: false };
    return { text: `Loom has no Lead tool named ${tool}.`, isError: true };
  }
}
