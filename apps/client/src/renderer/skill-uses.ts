import { subagentOfCall, type AgentCommand, type Subagent, type ToolItem, type TranscriptItem } from '../shared/api';
import { promptTokens } from './prompt-tokens';

export type SkillUser = 'user' | 'agent' | 'subagent';

export interface SkillFiring {
  at?: number;
  itemId?: number;
  subagent?: string;
}

export interface SkillUse {
  name: string;
  by: SkillUser;
  firings: SkillFiring[];
  call?: ToolItem;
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

interface Fired extends SkillFiring {
  name: string;
  by: SkillUser;
  place: number;
  call?: ToolItem;
}

type ConversationSpot = Pick<Fired, 'place' | 'itemId' | 'subagent'>;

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
    if (item.kind === 'tool' && isSkillCall(item)) fired.push({ name: skillNameOf(item), by, at, call: item, ...spotOf(place, item) });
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
  return { place, subagent: subagent.description, ...(place !== -1 && { itemId: items[place]!.id }) };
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
  for (const use of fired.sort((a, b) => newestFirst(b, a))) {
    const key = `${use.by} ${use.name}`;
    groups.set(key, [...(groups.get(key) ?? []), use]);
  }
  return [...groups.values()]
    .sort((a, b) => newestFirst(a.at(-1)!, b.at(-1)!))
    .map((uses) => {
      const { name, by } = uses[0]!;
      const call = uses.findLast((use) => use.call)?.call;
      return { name, by, firings: uses.map(firingOf), ...(call && { call }) };
    });
}

function firingOf({ at, itemId, subagent }: Fired): SkillFiring {
  return { ...(at !== undefined && { at }), ...(itemId !== undefined && { itemId }), ...(subagent !== undefined && { subagent }) };
}
