import { signedIn, started, tempDir, tempMachine, waitFor, type AcpMessage, type AcpTurn, type ClaudeAcpMessage, type MainHarness, type Machine } from './harness';
import type { TranscriptItem } from '../../src/shared/api';
import { BROWSER_INSTRUCTIONS, SESSION_INSTRUCTIONS } from '../../src/main/sessions/session-instructions';

export const DEFAULT_INSTRUCTIONS = `${SESSION_INSTRUCTIONS}\n\n${BROWSER_INSTRUCTIONS}`;

export const mcpEnv = (m: AcpMessage | ClaudeAcpMessage) => (m.message.params!.mcpServers as Array<{ env: Array<{ name: string; value: string }> }>)[0]!.env;

const models = [
  { providerID: 'anthropic', id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5', variants: ['low', 'high'] },
  { providerID: 'anthropic', id: 'claude-fable-5-2', name: 'Claude Fable 5.2', variants: ['high', 'max'] },
];
export const textOf = (m: AcpMessage) => (m.message.params!.prompt as Array<{ text?: string }>).map((block) => block.text ?? '').join('');
export const promptsTo = (machine: Machine, first: string) => {
  const prompts = machine.acpMessages().filter((m) => m.message.method === 'session/prompt');
  const pid = prompts.find((m) => textOf(m).includes(first))!.pid;
  return prompts.filter((m) => m.pid === pid).map(textOf);
};
export const delegates = (m: AcpMessage) => mcpEnv(m).some((v) => v.name === 'LOOM_NESTED_SESSIONS');
export const elsewhere = { permission: { toolCallId: 'call_w', name: 'write', title: '/etc/hosts', kind: 'edit', locations: [{ path: '/etc/hosts' }], rawInput: { path: '/etc/hosts', content: 'hi\n' } } };
export const loomTool = (name: string, args: Record<string, unknown> = {}) => ({ loomTool: { name, arguments: args } });
export const startSession = (args: Record<string, unknown>) => loomTool('start_session', args);
export const toolOutputs = (items: TranscriptItem[]) => items.flatMap((i) => (i.kind === 'tool' && i.title.startsWith('loom_') ? [{ status: i.status, output: i.output ?? '' }] : []));
export const turnDone = (main: MainHarness, id: number) => waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'agent' && i.text === 'Done.'), { sessionId: id });

export function parentMachine(root: { prompt: string; chunks: NonNullable<AcpTurn['chunks']>; after?: AcpTurn['after']; then?: AcpTurn[] }, others: Record<string, AcpTurn[]> = {}) {
  const machine = tempMachine();
  const checkout = machine.gitClone(machine.gitOrigin('billing-api', 'main'), 'billing-api');
  machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, models, acp: { turns: [{ chunks: ['Started.'] }], promptTurns: { [root.prompt]: [{ chunks: root.chunks, after: root.after }, ...(root.then ?? [])], ...others } } });
  return { machine, checkout };
}

export async function withNestedSessions(machine: Machine, checkout: string, userDataDir = tempDir('loom-user-data-')) {
  const main = await started(machine, userDataDir);
  await main.api.invoke('settings.set', { nestedSessions: true });
  const project = await main.api.invoke('projects.link', { path: checkout });
  return { main, project };
}
