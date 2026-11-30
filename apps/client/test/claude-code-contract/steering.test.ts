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

describe.skipIf(!enabled)('real Claude Code: steering', () => {
  it('takes a message into the run going with _session/steering, and prompts with one when no run is going', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'loom-claude-code-steering-'));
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
    const ended = () => events.filter((e) => e.type === 'run-settled' || e.type === 'run-failed');
    const said = () => events.flatMap((e) => (e.type === 'text-delta' ? [e.text] : [])).join('');
    await agent.configure({ model: 'haiku' });
    expect(agent.steer).toBeDefined();

    agent.prompt({ text: 'Run `sleep 6` with the Bash tool in the foreground. Then end your turn, saying only: slept.', files: [] });
    await until(() => events.some((e) => e.type === 'tool-started' && e.name === 'Bash'));
    await agent.steer!({ text: 'Also end your reply with the word BANANA.', files: [] });
    await until(() => ended().length > 0);

    expect(ended()).toEqual([{ type: 'run-settled' }]);
    expect(events.filter((e) => e.type === 'run-started')).toHaveLength(1);
    expect(said()).toContain('BANANA');

    await agent.steer!({ text: 'Say only: CHERRY.', files: [] });
    await until(() => ended().length > 1);

    expect(ended()).toEqual([{ type: 'run-settled' }, { type: 'run-settled' }]);
    expect(events.filter((e) => e.type === 'run-started')).toHaveLength(2);
    expect(said()).toContain('CHERRY');
  });
});
