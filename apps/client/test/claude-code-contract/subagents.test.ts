import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentEvent, AgentSession, SubagentReport } from '../../src/main/agents/adapter';
import { claudeCode, enabled, sessionIn } from './local';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

const countingPrompt = (to: number) => `Run exactly this in one foreground Bash call with timeout 120000: \`for i in $(seq 1 ${to}); do echo $i; sleep 1; done\`. Then reply done.`;

describe.skipIf(!enabled)("real Claude Code: Subagents", () => {
  it('reports each Subagent with its description, type and model, linked to its launch, and stops one alone', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'loom-claude-code-subagents-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    execFileSync('git', ['init', '--quiet', dir]);
    const events: AgentEvent[] = [];
    const latest = new Map<string, SubagentReport>();
    const waiters: Array<() => void> = [];
    let agent: AgentSession | undefined;
    agent = await claudeCode().open(
      sessionIn(dir, (event) => {
        events.push(event);
        if (event.type === 'subagent-status') latest.set(event.subagent.subagentId, event.subagent);
        if (event.type === 'approval-asked') agent?.answer(event.requestId, { kind: 'approval', approved: true });
        for (const wake of waiters.splice(0)) wake();
      }),
    );
    cleanups.push(() => agent!.close());
    const until = async (check: () => boolean) => {
      while (!check()) await new Promise<void>((resolve) => waiters.push(resolve));
    };
    const busy = (description: string) => () => {
      const report = [...latest.values()].find((r) => r.description === description);
      return !!report && events.some((e) => e.type === 'subagent-event' && e.subagentId === report.subagentId && e.event.type === 'tool-started');
    };
    await agent.configure({ model: 'haiku' });

    agent.prompt({
      text: `Use the Agent tool twice in one message, both with subagent_type general-purpose, model haiku and run_in_background true: one with description "counter A" and prompt "${countingPrompt(40)}", one with description "counter B" and prompt "${countingPrompt(15)}". Then wait for both and reply with their answers.`,
      files: [],
    });
    await until(() => busy('counter A')() && busy('counter B')());

    const a = [...latest.values()].find((r) => r.description === 'counter A')!;
    const b = [...latest.values()].find((r) => r.description === 'counter B')!;
    expect(a).toMatchObject({ depth: 1, status: 'running', agent: 'general-purpose', toolCallId: expect.stringMatching(/^toolu_/) });
    expect(events).toContainEqual({ type: 'tool-started', toolCallId: a.toolCallId, title: 'counter A', status: 'running', subagentId: a.subagentId });
    expect(agent.stopSubagent).toBeDefined();

    await agent.stopSubagent!(a.subagentId);
    await until(() => latest.get(a.subagentId)?.status === 'interrupted');
    expect(latest.get(b.subagentId)?.status).toBe('running');
    await until(() => latest.get(b.subagentId)?.status === 'completed');
    expect(latest.get(b.subagentId)?.model).toMatch(/haiku/);
  });
});
