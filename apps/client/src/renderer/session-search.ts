import { mergeRequestRef, type ConversationMatch, type Project, type Session } from '../shared/api';
import type { MachineInView } from '../shared/machines';
import { machineRunning } from './machines';
import { onePerGroup } from './shown-projects';
import { isSnoozed } from './Snooze';

export type Filter = { kind: 'is' | 'project' | 'has' | 'machine'; value: string };

export interface SessionQuery {
  filters: Filter[];
  words: string[];
}

const tokenWith = (kinds: string) => new RegExp(`(${kinds}):(?:"([^"]*)"?|(\\S*))|(\\S+)`, 'gi');
const TOKEN = tokenWith('is|project|has');
const TOKEN_WITH_MACHINES = tokenWith('is|project|has|machine');

function tokenOf(machines: MachineInView[]): RegExp {
  return machines.length ? TOKEN_WITH_MACHINES : TOKEN;
}

export function parseQuery(query: string, machines: MachineInView[]): SessionQuery {
  const filters: Filter[] = [];
  const words: string[] = [];
  for (const [, kind, quoted, plain, word] of query.matchAll(tokenOf(machines))) {
    const value = (quoted ?? plain ?? '').toLowerCase();
    if (word !== undefined) words.push(word.toLowerCase());
    else if (value) filters.push({ kind: kind!.toLowerCase() as Filter['kind'], value });
  }
  return { filters, words };
}

export function filterToken({ kind, value }: Filter): string {
  return /\s/.test(value) ? `${kind}:"${value}"` : `${kind}:${value}`;
}

const IS_FILTERS: Record<string, (s: Session) => boolean> = {
  waiting: (s) => s.status === 'waiting',
  snoozed: isSnoozed,
  working: (s) => s.status === 'working',
  archived: (s) => s.status === 'archived',
  unread: (s) => s.unread,
};

export function suggestedFilters(projects: Project[], machines: MachineInView[]): string[] {
  return [
    ...Object.keys(IS_FILTERS).map((value) => `is:${value}`),
    ...['mr', 'issue'].map((value) => `has:${value}`),
    ...machines.map(({ name }) => filterToken({ kind: 'machine', value: name })),
    ...onePerGroup(projects).map((p) => filterToken({ kind: 'project', value: p.name })),
  ];
}

export function toggleFilter(query: string, token: string, machines: MachineInView[]): string {
  const wanted = token.toLowerCase();
  const tokens = [...query.matchAll(tokenOf(machines))].map((match) => match[0]);
  const next = tokens.some((t) => t.toLowerCase() === wanted) ? tokens.filter((t) => t.toLowerCase() !== wanted) : [...tokens, token];
  return next.length ? `${next.join(' ')} ` : '';
}

const STATUS_ORDER: Record<Session['status'], number> = { waiting: 0, working: 1, archived: 2 };

export interface SessionHit {
  session: Session;
  said?: ConversationMatch;
}

export function searchSessions(sessions: Session[], projects: Project[], machines: MachineInView[], { filters, words }: SessionQuery, conversations: ConversationMatch[] = []): SessionHit[] {
  const said = new Map(conversations.map((match) => [match.id, match]));
  const projectOf = (s: Session) => projects.find((p) => p.id === s.projectId);
  const machineNameOf = (s: Session) => machineRunning(s.id, machines)?.name;
  const passes = (s: Session, { kind, value }: Filter) => {
    switch (kind) {
      case 'is':
        return Object.hasOwn(IS_FILTERS, value) && IS_FILTERS[value]!(s);
      case 'has':
        return value === 'mr' ? !!s.mergeRequest : value === 'issue' ? !!s.issue : true;
      case 'project':
        return !!projectOf(s)?.name.toLowerCase().startsWith(value);
      case 'machine':
        return !!machineNameOf(s)?.toLowerCase().startsWith(value);
    }
  };
  const haystack = (s: Session) => {
    const project = projectOf(s);
    return [s.title, s.branch, project?.name, machineNameOf(s), s.issue && `#${s.issue.number}`, s.mergeRequest && mergeRequestRef(project?.forge.kind, s.mergeRequest.number)]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
  };
  return sessions
    .flatMap((session): SessionHit[] => {
      if (!filters.every((f) => passes(session, f))) return [];
      const found = haystack(session);
      const unfound = words.filter((word) => !found.includes(word));
      if (!unfound.length) return [{ session }];
      const match = said.get(session.id);
      return match && unfound.every((word) => match.words.some((held) => held.includes(word))) ? [{ session, said: match }] : [];
    })
    .sort(
      (a, b) =>
        Number(a.said !== undefined) - Number(b.said !== undefined) ||
        STATUS_ORDER[a.session.status] - STATUS_ORDER[b.session.status] ||
        b.session.updatedAt - a.session.updatedAt,
    );
}
