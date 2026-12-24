import { startMain, tempDir, tempMachine, waitFor, type AcpMessage, type AcpTurn, type ClaudeAcpMessage, type MainHarness, type Machine, type OpencodeScript } from './harness';
import type { EnvironmentStatus, Session, TranscriptItem } from '../../src/shared/api';
import { BROWSER_INSTRUCTIONS, SESSION_INSTRUCTIONS } from '../../src/main/sessions/session-instructions';

export const DEFAULT_INSTRUCTIONS = `${SESSION_INSTRUCTIONS}\n\n${BROWSER_INSTRUCTIONS}`;

const ready = (envs: EnvironmentStatus[]) => envs.find((e) => e.id === 'native')?.agents?.some((a) => a.state === 'ready') === true;
export const signedIn = [{ id: 'anthropic', name: 'Anthropic', connections: [{ type: 'api' }] }];

export const mcpEnv = (m: AcpMessage | ClaudeAcpMessage) => (m.message.params!.mcpServers as Array<{ env: Array<{ name: string; value: string }> }>)[0]!.env;

export const session = (id: number, check: (s: Session) => boolean) => (sessions: Session[]) => sessions.some((s) => s.id === id && check(s));

export async function started(machine: Machine, userDataDir: string) {
  const main = await startMain({ machine, userDataDir });
  await waitFor(main.api, 'environments', ready);
  return main;
}

const models = [
  { providerID: 'anthropic', id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5', variants: ['low', 'high'] },
  { providerID: 'anthropic', id: 'claude-fable-5-2', name: 'Claude Fable 5.2', variants: ['high', 'max'] },
];
export const loomTool = (name: string, args: Record<string, unknown> = {}) => ({ loomTool: { name, arguments: args } });
export const startSession = (args: Record<string, unknown>) => loomTool('start_session', args);
export const toolOutputs = (items: TranscriptItem[]) => items.flatMap((i) => (i.kind === 'tool' && i.title.startsWith('loom_') ? [{ status: i.status, output: i.output ?? '' }] : []));
export const turnDone = (main: MainHarness, id: number) => waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'agent' && i.text === 'Done.'), { sessionId: id });

export function parentMachine(root: { prompt: string; chunks: NonNullable<AcpTurn['chunks']>; after?: AcpTurn['after']; then?: AcpTurn[] }, others: Record<string, AcpTurn[]> = {}, acp: Omit<NonNullable<OpencodeScript['acp']>, 'turns' | 'promptTurns'> = {}) {
  const machine = tempMachine();
  const checkout = machine.gitClone(machine.gitOrigin('billing-api', 'main'), 'billing-api');
  machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, models, acp: { turns: [{ chunks: ['Started.'] }], promptTurns: { [root.prompt]: [{ chunks: root.chunks, after: root.after }, ...(root.then ?? [])], ...others }, ...acp } });
  return { machine, checkout };
}

export async function withNestedSessions(machine: Machine, checkout: string, userDataDir = tempDir('loom-user-data-')) {
  const main = await started(machine, userDataDir);
  await main.api.invoke('settings.set', { nestedSessions: true });
  const project = await main.api.invoke('projects.link', { path: checkout });
  return { main, project };
}
