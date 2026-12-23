import type { SubagentType } from '../../shared/api';
import type { AgentEnvironment } from './adapter';
import { initializeClaudeCode } from './claude-code-initialize';

const MENTIONABLE_NAME = /^[\w:.@-]+$/;

export async function claudeCodeSubagentTypes(environment: AgentEnvironment, directory: string): Promise<SubagentType[]> {
  const agents = (await initializeClaudeCode(environment, directory))?.agents;
  if (!Array.isArray(agents)) throw new Error('Claude Code listed no Subagents');
  return agents.flatMap((agent: { name?: unknown; description?: unknown } | null) => {
    if (typeof agent?.name !== 'string' || !MENTIONABLE_NAME.test(agent.name)) return [];
    const description = typeof agent.description === 'string' && agent.description ? agent.description : undefined;
    return [{ name: agent.name, mention: `@"${agent.name} (agent)"`, ...(description ? { description } : {}) }];
  });
}
