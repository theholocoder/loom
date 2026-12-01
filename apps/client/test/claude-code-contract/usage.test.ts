// The opt-in real Claude Code contract suite, for usage (ADR 0012): what a
// run used, as the wrapper reports it at the end of the prompt, is in the
// session's transcript, as the bridge's `claude.conversations` and
// `claude.steps` read it, which seam A's stand-in assumes.
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentEvent, AgentSession } from '../../src/main/agents/adapter';
import { claudeCodeUsage } from '../../src/main/agents/claude-code-usage';
import { systemClock } from '../../src/main/clock';
import { BridgeConnection } from '../../src/main/environments/bridge-connection';
import { bridgeBinaryPath } from '../../src/main/environments/bridge-path';
import type { BridgeCall } from '../../src/main/environments/exec';
import { totalTokens, type TokenCounts } from '../../src/shared/api';
import { claudeCode, enabled, sessionIn } from './local';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

function bridge(): BridgeCall {
  const child = spawn(bridgeBinaryPath(fileURLToPath(new URL('../../../../bridge/dist', import.meta.url))), [], { stdio: ['pipe', 'pipe', 'pipe'] });
  const connection = new BridgeConnection(child, systemClock);
  cleanups.push(() => connection.close());
  return (method, timeoutMs, params) => connection.request(method, timeoutMs, params);
}

describe.skipIf(!enabled)("real Claude Code: its transcripts' usage", () => {
  it('keeps each step of a run in the session’s transcript, with what the run used', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'loom-claude-code-usage-')));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    execFileSync('git', ['init', '--quiet', dir]);
    const events: AgentEvent[] = [];
    const waiters: Array<() => void> = [];
    const agent: AgentSession = await claudeCode().open(
      sessionIn(dir, (event) => {
        events.push(event);
        for (const wake of waiters.splice(0)) wake();
      }),
    );
    cleanups.push(() => agent.close());
    const started = Date.now();

    agent.prompt({ text: 'Reply with just the word OK.', files: [] });
    while (!events.some((e) => e.type === 'run-settled' || e.type === 'run-failed')) await new Promise<void>((resolve) => waiters.push(resolve));
    const reported = events.flatMap((e) => (e.type === 'turn-usage' ? [e.tokens] : []));
    const call = bridge();
    const conversations = await claudeCodeUsage.conversations(call, started);
    const steps = await claudeCodeUsage.steps(call, agent.id);

    expect(conversations).toContainEqual(expect.objectContaining({ id: agent.id, directory: dir }));
    expect(steps.length).toBeGreaterThan(0);
    for (const step of steps) {
      expect(step.id).toMatch(/^msg_/);
      expect(step.model).toMatch(/^claude-/);
      expect(step.cost).toBeNull();
    }
    expect(steps.at(-1)!.endsRun).toBe(true);
    expect(reported).toHaveLength(1);
    const used = steps.reduce<TokenCounts>((sum, s) => ({ input: sum.input + s.tokens.input, output: sum.output + s.tokens.output, reasoning: sum.reasoning + s.tokens.reasoning, cacheRead: sum.cacheRead + s.tokens.cacheRead, cacheWrite: sum.cacheWrite + s.tokens.cacheWrite }), { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 });
    expect(totalTokens(used)).toBe(totalTokens(reported[0]!));
  });

  it('says how it is billed: on a subscription’s plan when signed in to claude.ai with one, else by the API', async () => {
    const status = JSON.parse(execFileSync('claude', ['auth', 'status', '--json'], { encoding: 'utf8' })) as Record<string, unknown>;
    const billing = await claudeCodeUsage.billing!(bridge());

    expect(status).toEqual(expect.objectContaining({ loggedIn: true, authMethod: expect.any(String) as string, apiProvider: expect.any(String) as string }));
    if (status.authMethod === 'claude.ai' && typeof status.subscriptionType === 'string') expect(billing).toEqual({ plan: expect.stringMatching(/^[A-Z]/) as string });
    else expect(billing).toEqual({});
  });
});
