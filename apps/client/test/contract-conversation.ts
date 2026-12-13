import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach } from 'vitest';
import type { AgentEvent, AgentSession, OpenOptions } from '../src/main/agents/adapter';
import { bridgeBinaryPath } from '../src/main/environments/bridge-path';

type LoomTools = NonNullable<OpenOptions['loomTools']>;

export const bridgeBinary = bridgeBinaryPath(fileURLToPath(new URL('../../../bridge/dist', import.meta.url)));

export const loomTools = (env: LoomTools['env'] = []): LoomTools => ({ command: bridgeBinary, args: ['mcp'], env });

export type Open = (dir: string, onEvent: OpenOptions['onEvent']) => Promise<AgentSession>;

export interface Turn {
  ended: AgentEvent['type'];
  events: AgentEvent[];
}

export interface Conversation {
  say(text: string): Promise<Turn>;
}

export function conversations(): (prefix: string, open: Open) => Promise<Conversation> {
  const cleanups: Array<() => unknown> = [];
  afterEach(async () => {
    while (cleanups.length) await cleanups.pop()!();
  });
  return async (prefix, open) => {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    execFileSync('git', ['-C', dir, '-c', 'user.name=Dev', '-c', 'user.email=dev@example.com', '-c', 'commit.gpgsign=false', 'init', '--quiet', '--initial-branch=main']);
    let events: AgentEvent[] = [];
    let settle: (event: AgentEvent) => void = () => {};
    const agent = await open(dir, (event) => {
      events.push(event);
      if (event.type === 'approval-asked') agent.answer(event.requestId, { kind: 'approval', approved: true });
      if (event.type === 'run-settled' || event.type === 'run-failed' || event.type === 'closed') settle(event);
    });
    cleanups.push(() => agent.close());
    return {
      async say(text) {
        events = [];
        const ended = new Promise<AgentEvent>((resolve) => (settle = resolve));
        agent.prompt({ text, files: [] });
        return { ended: (await ended).type, events };
      },
    };
  };
}
