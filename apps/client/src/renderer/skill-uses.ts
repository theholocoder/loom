import { subagentOfCall, type AgentCommand, type Subagent, type ToolItem, type TranscriptItem } from '../shared/api';
import { promptTokens } from './prompt-tokens';

export type SkillUser = 'user' | 'agent' | 'subagent';

export interface SkillUse {
  name: string;
  by: SkillUser;
  count: number;
  lastAt?: number;
  itemId?: number;
}

export interface SkillSources {
  commands: readonly Pick<AgentCommand, 'name' | 'kind'>[];
  subagents?: readonly Subagent[];
  subagentItems?: ReadonlyMap<string, readonly TranscriptItem[]>;
}

export function isSkillCall(call: Pick<ToolItem, 'name'>): boolean {
  return call.name?.toLowerCase() === 'skill';
}

export function skillNameOf(call: Pick<ToolItem, 'input' | 'title'>): string {
  try {
    const { skill, name } = JSON.parse(call.input ?? '{}') as { skill?: unknown; name?: unknown };
    const named = [skill, name].find((value): value is string => typeof value === 'string' && value !== '');
    if (named) return named;
  } catch {}
  return call.title.replace(/^Load skill:\s*/, '');
}

interface Fired {
  name: string;
  by: SkillUser;
  at?: number;
  place: number;
  itemId?: number;
}

type ConversationSpot = Pick<Fired, 'place' | 'itemId'>;

function skillsSentIn(items: readonly TranscriptItem[], commands: SkillSources['commands']): Fired[] {
  const skills = commands.filter((command) => command.kind === 'skill');
  return items.flatMap((item, place) =>
    item.kind === 'user' ? promptTokens(item.text, { commands: skills, subagents: [], paths: [], attachments: [] }).map((token) => ({ name: token.label, by: 'user' as const, at: item.at, place, itemId: item.id })) : [],
  );
}

function skillsLoadedIn(items: readonly TranscriptItem[], by: SkillUser, spotOf: (place: number, item: TranscriptItem) => ConversationSpot, startedAt?: number): Fired[] {
  const fired: Fired[] = [];
  let at = startedAt;
  items.forEach((item, place) => {
    if ('at' in item && item.at !== undefined) at = item.at;
    if (item.kind === 'tool' && isSkillCall(item)) fired.push({ name: skillNameOf(item), by, at, ...spotOf(place, item) });
  });
  return fired;
}

function rootOf(subagent: Subagent, subagents: readonly Subagent[]): Subagent {
  const seen = new Set<string>();
  let root = subagent;
  while (root.parentId !== undefined && !seen.has(root.id)) {
    seen.add(root.id);
    const parent = subagents.find((s) => s.id === root.parentId);
    if (!parent) break;
    root = parent;
  }
  return root;
}

function startOf(subagent: Subagent, items: readonly TranscriptItem[], subagents: readonly Subagent[]): ConversationSpot {
  const root = rootOf(subagent, subagents);
  const place = items.findIndex((item) => item.kind === 'tool' && subagentOfCall(item, [root]) !== undefined);
  return place === -1 ? { place } : { place, itemId: items[place]!.id };
}

const newestFirst = (a: Fired, b: Fired) => b.place - a.place || (b.at ?? 0) - (a.at ?? 0);

export function skillUses(items: readonly TranscriptItem[], { commands, subagents = [], subagentItems = new Map() }: SkillSources): SkillUse[] {
  const fired = [
    ...skillsSentIn(items, commands),
    ...skillsLoadedIn(items, 'agent', (place, item) => ({ place, itemId: item.id })),
    ...subagents.flatMap((subagent) => {
      const start = startOf(subagent, items, subagents);
      return skillsLoadedIn(subagentItems.get(subagent.id) ?? [], 'subagent', () => start, subagent.startedAt);
    }),
  ];
  const groups = new Map<string, Fired[]>();
  for (const use of fired) {
    const key = `${use.by} ${use.name}`;
    groups.set(key, [...(groups.get(key) ?? []), use]);
  }
  const latest = [...groups.values()].map((uses) => ({ uses, last: uses.reduce((a, b) => (newestFirst(b, a) <= 0 ? b : a)) }));
  return latest
    .sort((a, b) => newestFirst(a.last, b.last))
    .map(({ uses, last }) => ({ name: last.name, by: last.by, count: uses.length, ...(last.at !== undefined && { lastAt: last.at }), ...(last.itemId !== undefined && { itemId: last.itemId }) }));
}
