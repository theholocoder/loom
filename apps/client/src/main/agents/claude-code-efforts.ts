import { DEFAULT_EFFORT } from '../../shared/api';
import type { AgentEnvironment } from './adapter';
import { initializeClaudeCode } from './claude-code-initialize';

export async function claudeCodeEfforts(environment: AgentEnvironment, directory: string): Promise<Map<string, string[]>> {
  const models = (await initializeClaudeCode(environment, directory).catch(() => undefined))?.models;
  if (!Array.isArray(models)) return new Map();
  return new Map(
    models.flatMap((model: { value?: unknown; supportedEffortLevels?: unknown } | null): [string, string[]][] => {
      if (typeof model?.value !== 'string') return [];
      const levels = Array.isArray(model.supportedEffortLevels) ? model.supportedEffortLevels.filter((level) => typeof level === 'string') : [];
      return [[model.value, levels.length ? [DEFAULT_EFFORT, ...levels] : []]];
    }),
  );
}
