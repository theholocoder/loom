import type { Subagent, TranscriptItem } from '../shared/api';
import { promptTokens } from './prompt-tokens';

type Tool = Extract<TranscriptItem, { kind: 'tool' }>;

export type SkillTrigger = 'user' | 'agent';

export interface SkillUse {
  name: string;
  trigger: SkillTrigger;
  bySubagent: boolean;
  count: number;
  lastAt?: number;
  itemId?: number;
}

export interface SkillSources {
  skills: ReadonlySet<string>;
  subagents?: readonly Subagent[];
  subagentItems?: ReadonlyMap<string, readonly TranscriptItem[]>;
}

export function isSkillCall(call: Pick<Tool, 'name'>): boolean {
  return call.name?.toLowerCase() === 'skill';
}

export function skillNameOf(call: Pick<Tool, 'input' | 'title'>): string {
  try {
    const { skill, name } = JSON.parse(call.input ?? '{}') as { skill?: unknown; name?: unknown };
    const named = [skill, name].find((value): value is string => typeof value === 'string' && value !== '');
    if (named) return named;
  } catch {}
  return call.title.replace(/^Load skill:\s*/, '');
}

interface Fired {
  name: string;
  trigger: SkillTrigger;
  bySubagent: boolean;
  at?: number;
  place: number;
  itemId?: number;
}

type SkillCommands = Parameters<typeof promptTokens>[1]['commands'];

function firedIn(items: readonly TranscriptItem[], commands: SkillCommands, where: (at: number, item: TranscriptItem) => Pick<Fired, 'place' | 'itemId'>, bySubagent: boolean, startedAt?: number): Fired[] {
  const fired: Fired[] = [];
  let at = startedAt;
  items.forEach((item, index) => {
    if ('at' in item && item.at !== undefined) at = item.at;
    if (item.kind === 'user' && !bySubagent) {
      for (const token of promptTokens(item.text, { commands, subagents: [], paths: [], attachments: [] })) fired.push({ name: token.label, trigger: 'user', bySubagent, at, ...where(index, item) });
    }
    if (item.kind === 'tool' && isSkillCall(item)) fired.push({ name: skillNameOf(item), trigger: 'agent', bySubagent, at, ...where(index, item) });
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

export function skillUses(items: readonly TranscriptItem[], { skills, subagents = [], subagentItems = new Map() }: SkillSources): SkillUse[] {
  const commands = [...skills].map((name) => ({ name, kind: 'skill' as const }));
  const fired = firedIn(items, commands, (place, item) => ({ place, itemId: item.id }), false);
  for (const subagent of subagents) {
    const root = rootOf(subagent, subagents);
    const place = items.findIndex((item) => item.kind === 'tool' && (item.subagentId === root.id || (root.toolCallId !== undefined && item.toolCallId === root.toolCallId)));
    const started = place === -1 ? {} : { itemId: items[place]!.id };
    fired.push(...firedIn(subagentItems.get(subagent.id) ?? [], commands, () => ({ place: place === -1 ? items.length : place, ...started }), true, subagent.startedAt));
  }
  const uses = new Map<string, SkillUse & { place: number }>();
  for (const use of fired) {
    const key = JSON.stringify([use.name, use.trigger, use.bySubagent]);
    const was = uses.get(key);
    const later = !was || use.place > was.place || (use.place === was.place && (use.at ?? 0) >= (was.lastAt ?? 0));
    const latest = later ? use : { ...use, place: was.place, at: was.lastAt, itemId: was.itemId };
    uses.set(key, {
      name: use.name,
      trigger: use.trigger,
      bySubagent: use.bySubagent,
      count: (was?.count ?? 0) + 1,
      place: latest.place,
      ...(latest.at !== undefined && { lastAt: latest.at }),
      ...(latest.itemId !== undefined && { itemId: latest.itemId }),
    });
  }
  return [...uses.values()].sort((a, b) => b.place - a.place || (b.lastAt ?? 0) - (a.lastAt ?? 0)).map(({ place: _, ...use }) => use);
}
