import { createServer } from 'node:net';
import { createInterface } from 'node:readline';
import { describe, expect, it, onTestFinished } from 'vitest';
import type { AgentEvent, AgentSession, LoomTools, OpenOptions } from '../src/main/agents/adapter';
import type { LeadCall } from '../src/main/environments/bridge-connection';
import { conversation, loomTools } from './agent-contract';

type OpenWithLoomTools = (dir: string, tools: LoomTools, onEvent: OpenOptions['onEvent']) => Promise<AgentSession>;

const TOKEN = 'contract-lead';
const SESSIONS = [{ id: 7, title: 'Spec the checkout steps', status: 'working' }];

async function standInBridge(): Promise<{ address: string; calls: LeadCall[] }> {
  const calls: LeadCall[] = [];
  const server = createServer((socket) => {
    createInterface({ input: socket }).once('line', (line) => {
      calls.push(JSON.parse(line) as LeadCall);
      socket.end(JSON.stringify({ text: JSON.stringify(SESSIONS), isError: false }) + '\n');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  onTestFinished(() => void server.close());
  const { port } = server.address() as { port: number };
  return { address: `127.0.0.1:${port}`, calls };
}

export function describeLeadTools(agent: string, enabled: boolean, open: OpenWithLoomTools, calledListSessions: (events: AgentEvent[]) => boolean): void {
  describe.skipIf(!enabled)(`real ${agent}: a Lead's tools`, () => {
    it('names its call of list_sessions, and gives the model what the Client answered', async () => {
      const bridge = await standInBridge();
      const tools = loomTools([
        { name: 'LOOM_BRIDGE_ADDRESS', value: bridge.address },
        { name: 'LOOM_LEAD_TOKEN', value: TOKEN },
      ]);
      const loom = await conversation('loom-lead-tools-', (dir, onEvent) => open(dir, tools, onEvent));

      const { ended, events } = await loom.say("Call Loom's list_sessions tool once. Do nothing else, then reply with the title of the Session it lists, alone.");

      expect(ended).toBe('run-settled');
      expect(calledListSessions(events)).toBe(true);
      expect(bridge.calls).toMatchObject([{ token: TOKEN, tool: 'list_sessions' }]);
      expect(events.flatMap((e) => (e.type === 'text-delta' ? [e.text] : [])).join('')).toContain('Spec the checkout steps');
    });
  });
}
