import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentEvent, AgentSession } from '../../src/main/agents/adapter';
import { claudeCode, enabled, sessionIn } from './local';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

describe.skipIf(!enabled)('real Claude Code: background commands', () => {
  it("counts a command run in the background until it ends, after the prompt, and reads a command's output from its terminal", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'loom-claude-code-background-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    execFileSync('git', ['init', '--quiet', dir]);
    const events: AgentEvent[] = [];
    const waiters: Array<() => void> = [];
    let agent: AgentSession | undefined;
    agent = await claudeCode().open(
      sessionIn(dir, (event) => {
        events.push(event);
        if (event.type === 'approval-asked') agent?.answer(event.requestId, { kind: 'approval', approved: true });
        for (const wake of waiters.splice(0)) wake();
      }),
    );
    cleanups.push(() => agent!.close());
    const until = async (check: () => boolean) => {
      while (!check()) await new Promise<void>((resolve) => waiters.push(resolve));
    };
    const counts = () => events.flatMap((e) => (e.type === 'background-commands' ? [e.running] : []));
    await agent.configure({ model: 'haiku' });

    agent.prompt({
      text: 'In one Bash call with run_in_background true, run exactly: `for i in $(seq 1 12); do echo tick $i; sleep 1; done`. Then run `seq 1 3` in the foreground. Then end your turn at once, saying only: started.',
      files: [],
    });
    await until(() => events.some((e) => e.type === 'run-settled' || e.type === 'run-failed'));

    expect(events.find((e) => e.type === 'run-failed')).toBeUndefined();
    expect(counts()).toEqual([1]);
    const lines = events.find((e): e is Extract<AgentEvent, { type: 'tool-started' }> => e.type === 'tool-started' && e.name === 'Bash' && events.some((u) => u.type === 'tool-updated' && u.toolCallId === e.toolCallId && u.command === 'seq 1 3'));
    const output = events.flatMap((e) => (e.type === 'tool-updated' && e.toolCallId === lines?.toolCallId && e.output !== undefined ? [e.output] : []));
    expect(output.at(-1)).toBe('1\n2\n3');

    await until(() => counts().at(-1) === 0);
  });
});
