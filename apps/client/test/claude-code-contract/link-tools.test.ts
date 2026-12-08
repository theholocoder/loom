import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentEvent } from '../../src/main/agents/adapter';
import { bridgeBinaryPath } from '../../src/main/environments/bridge-path';
import { renderedPage } from '../../src/main/sessions/pages';
import { claudeCode, enabled, sessionIn } from './local';

const bridge = bridgeBinaryPath(fileURLToPath(new URL('../../../../bridge/dist', import.meta.url)));

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

describe.skipIf(!enabled)("real Claude Code: Loom's link tools", () => {
  it('names a call of link_merge_request mcp__loom__link_merge_request', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'loom-claude-code-link-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    execFileSync('git', ['init', '--quiet', dir]);
    const events: AgentEvent[] = [];
    let settle!: (event: AgentEvent) => void;
    const ended = new Promise<AgentEvent>((resolve) => (settle = resolve));
    const agent = await claudeCode().open({
      ...sessionIn(dir, (event) => {
        events.push(event);
        if (event.type === 'approval-asked' && agent) agent.answer(event.requestId, { kind: 'approval', approved: true });
        if (event.type === 'run-settled' || event.type === 'run-failed' || event.type === 'closed') settle(event);
      }),
      loomTools: { command: bridge, args: ['mcp'] },
    });
    cleanups.push(() => agent.close());

    agent.prompt({ text: "Link Merge request 12 to this Loom session with Loom's link_merge_request tool. Do nothing else, then reply with one word: done.", files: [] });
    expect((await ended).type).toBe('run-settled');

    const started = events.find((e): e is Extract<AgentEvent, { type: 'tool-started' }> => e.type === 'tool-started' && e.name === 'mcp__loom__link_merge_request');
    expect(started).toBeDefined();
    const input = events.filter((e) => (e.type === 'tool-started' || e.type === 'tool-updated') && e.toolCallId === started!.toolCallId).flatMap((e) => ('input' in e && e.input ? [e.input] : []));
    expect(input.at(-1)).toMatch(/"number":\s*12/);
  });

  it('names a call of render_html mcp__loom__render_html, its HTML whole', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'loom-claude-code-page-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    execFileSync('git', ['init', '--quiet', dir]);
    const events: AgentEvent[] = [];
    let settle!: (event: AgentEvent) => void;
    const ended = new Promise<AgentEvent>((resolve) => (settle = resolve));
    const agent = await claudeCode().open({
      ...sessionIn(dir, (event) => {
        events.push(event);
        if (event.type === 'approval-asked' && agent) agent.answer(event.requestId, { kind: 'approval', approved: true });
        if (event.type === 'run-settled' || event.type === 'run-failed' || event.type === 'closed') settle(event);
      }),
      loomTools: { command: bridge, args: ['mcp'] },
    });
    cleanups.push(() => agent.close());

    agent.prompt({ text: 'Call Loom\'s render_html tool with title "Numbers" and html <ul><li>One</li><li>Two</li></ul><p>END</p>. Do nothing else, then reply with one word: done.', files: [] });
    expect((await ended).type).toBe('run-settled');

    const started = events.find((e): e is Extract<AgentEvent, { type: 'tool-started' }> => e.type === 'tool-started' && e.name === 'mcp__loom__render_html');
    expect(started).toBeDefined();
    const input = events.filter((e) => (e.type === 'tool-started' || e.type === 'tool-updated') && e.toolCallId === started!.toolCallId).flatMap((e) => ('input' in e && e.input ? [e.input] : []));
    expect(renderedPage(input.at(-1))).toEqual({ title: 'Numbers', html: expect.stringMatching(/One[^]*Two[^]*END/) });
    expect(events.some((e) => e.type === 'approval-asked')).toBe(false);
  });
});
