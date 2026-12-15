import type { AgentCommand, SkillSource } from '../../shared/api';

const SOURCES: ReadonlySet<string> = new Set<SkillSource>(['project', 'personal', 'built-in']);

export function agentCommandsOf(kind: AgentCommand['kind'], list: unknown): AgentCommand[] {
  if (!Array.isArray(list)) return [];
  return list.flatMap((item: { name?: unknown; description?: unknown; source?: unknown }) => {
    if (typeof item?.name !== 'string' || !item.name) return [];
    const description = typeof item.description === 'string' && item.description ? item.description : undefined;
    const source = typeof item.source === 'string' && SOURCES.has(item.source) ? (item.source as SkillSource) : undefined;
    return [{ kind, name: item.name, ...(description ? { description } : {}), ...(source ? { source } : {}) }];
  });
}
