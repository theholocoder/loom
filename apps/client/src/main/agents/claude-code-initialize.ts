import type { AgentEnvironment } from './adapter';

const TIMEOUT_MS = 10_000;

const ARGS = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--strict-mcp-config', '--settings', JSON.stringify({ disableAllHooks: true })];

const INITIALIZE = { type: 'control_request', request_id: 'loom', request: { subtype: 'initialize' } };

export interface ClaudeCodeOffer {
  agents?: unknown;
  models?: unknown;
}

export async function initializeClaudeCode(environment: AgentEnvironment, directory: string): Promise<ClaudeCodeOffer | undefined> {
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
    const offer = offerIn(line);
    if (offer) return offer;
  }
  return undefined;
}

function offerIn(line: string): ClaudeCodeOffer | undefined {
  try {
    const message = JSON.parse(line) as { type?: unknown; response?: { response?: ClaudeCodeOffer } } | null;
    return message?.type === 'control_response' ? message.response?.response : undefined;
  } catch {
    return undefined;
  }
}
