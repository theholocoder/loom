import type { SubagentType } from '../../shared/api';
import type { AgentEnvironment } from './adapter';

const TIMEOUT_MS = 10_000;

const ARGS = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--strict-mcp-config', '--settings', JSON.stringify({ disableAllHooks: true })];

const INITIALIZE = { type: 'control_request', request_id: 'loom', request: { subtype: 'initialize' } };

const MENTIONABLE_NAME = /^[\w:.@-]+$/;

export async function claudeCodeSubagentTypes(environment: AgentEnvironment, directory: string): Promise<SubagentType[]> {
  const channel = await environment.openChannel({ command: 'claude', args: ARGS, cwd: directory, env: { CLAUDE_CODE_ENTRYPOINT: 'sdk-ts' } });
  const chunks: Buffer[] = [];
  const exited = new Promise<void>((resolve) => channel.listen({ onData: (chunk) => void chunks.push(chunk), onExit: () => resolve() }));
  const timer = setTimeout(() => void channel.kill().catch(() => {}), TIMEOUT_MS);
  try {
    await channel.write(`${JSON.stringify(INITIALIZE)}\n`);
    await channel.closeStdin();
    await exited;
  } finally {
    clearTimeout(timer);
  }
  for (const line of Buffer.concat(chunks).toString('utf8').split('\n')) {
    const types = subagentTypesIn(line);
    if (types) return types;
  }
  throw new Error('Claude Code listed no Subagents');
}

function subagentTypesIn(line: string): SubagentType[] | undefined {
  let message: { type?: unknown; response?: { response?: { agents?: unknown } } } | null;
  try {
    message = JSON.parse(line);
  } catch {
    return undefined;
  }
  const agents = message?.type === 'control_response' ? message.response?.response?.agents : undefined;
  if (!Array.isArray(agents)) return undefined;
  return agents.flatMap((agent: { name?: unknown; description?: unknown } | null) => {
    if (typeof agent?.name !== 'string' || !MENTIONABLE_NAME.test(agent.name)) return [];
    const description = typeof agent.description === 'string' && agent.description ? agent.description : undefined;
    return [{ name: agent.name, mention: `@"${agent.name} (agent)"`, ...(description ? { description } : {}) }];
  });
}
