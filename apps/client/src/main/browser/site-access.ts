import type { ApprovalDecision } from '../../shared/api';
import { isLocalSite } from '../../shared/browser';

export type SiteAnswer = { decision: Exclude<ApprovalDecision, 'deny'> } | { decision: 'deny'; message?: string } | { decision: 'unasked' };

export interface SiteAccessOptions {
  fullAccess: (sessionId: number) => boolean;
  always: () => string[];
  allowAlways: (site: string) => Promise<unknown>;
  ask: (sessionId: number, site: string) => Promise<SiteAnswer>;
}

interface Given {
  once: Set<string>;
  session: Set<string>;
  refused: Map<string, SiteAnswer>;
  asking: Map<string, Promise<SiteAnswer>>;
}

export class SiteAccess {
  private readonly sessions = new Map<number, Given>();

  constructor(private readonly options: SiteAccessOptions) {}

  may(sessionId: number, site: string | undefined): boolean {
    if (site === undefined) return false;
    if (isLocalSite(site) || this.options.fullAccess(sessionId) || this.options.always().includes(site)) return true;
    const given = this.sessions.get(sessionId);
    return !!given && (given.once.has(site) || given.session.has(site));
  }

  ask(sessionId: number, site: string): Promise<SiteAnswer> {
    const given = this.of(sessionId);
    const refused = given.refused.get(site);
    if (refused) return Promise.resolve(refused);
    let asking = given.asking.get(site);
    if (!asking) {
      asking = this.options.ask(sessionId, site).then(async (answer) => {
        given.asking.delete(site);
        if (answer.decision === 'deny') given.refused.set(site, answer);
        if (answer.decision === 'once' || answer.decision === 'session') given[answer.decision].add(site);
        if (answer.decision === 'always') await this.options.allowAlways(site).catch(() => given.session.add(site));
        return answer;
      });
      given.asking.set(site, asking);
    }
    return asking;
  }

  asking(sessionId: number): { site: string; answer: Promise<SiteAnswer> } | undefined {
    const [first] = this.sessions.get(sessionId)?.asking ?? [];
    return first && { site: first[0], answer: first[1] };
  }

  onlyOn(sessionId: number, site: string | undefined): void {
    const once = this.sessions.get(sessionId)?.once;
    for (const other of once ?? []) if (other !== site) once!.delete(other);
  }

  runStarted(sessionId: number): void {
    this.sessions.get(sessionId)?.refused.clear();
  }

  keepOnly(alive: Set<number>): void {
    for (const id of this.sessions.keys()) if (!alive.has(id)) this.sessions.delete(id);
  }

  private of(sessionId: number): Given {
    let given = this.sessions.get(sessionId);
    if (!given) this.sessions.set(sessionId, (given = { once: new Set(), session: new Set(), refused: new Map(), asking: new Map() }));
    return given;
  }
}
