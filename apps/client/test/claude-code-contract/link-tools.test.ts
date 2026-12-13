import { describe, expect, it } from 'vitest';
import type { AgentEvent } from '../../src/main/agents/adapter';
import { renderedPage } from '../../src/main/sessions/pages';
import { conversations, loomTools } from '../contract-conversation';
import { claudeCode, enabled, sessionIn } from './local';

const start = conversations();
const withLoomTools = (prefix: string) => start(prefix, (dir, onEvent) => claudeCode().open({ ...sessionIn(dir, onEvent), loomTools: loomTools() }));

function lastInputOf(events: AgentEvent[], tool: string): string | undefined {
  const started = events.find((e): e is Extract<AgentEvent, { type: 'tool-started' }> => e.type === 'tool-started' && e.name === tool);
  expect(started, `no call of ${tool}`).toBeDefined();
  return events.flatMap((e) => ((e.type === 'tool-started' || e.type === 'tool-updated') && e.toolCallId === started!.toolCallId && e.input ? [e.input] : [])).at(-1);
}

describe.skipIf(!enabled)("real Claude Code: Loom's link tools", () => {
  it('names a call of link_merge_request mcp__loom__link_merge_request', async () => {
    const conversation = await withLoomTools('loom-claude-code-link-');

    const { ended, events } = await conversation.say("Link Merge request 12 to this Loom session with Loom's link_merge_request tool. Do nothing else, then reply with one word: done.");
    expect(ended).toBe('run-settled');

    const input = lastInputOf(events, 'mcp__loom__link_merge_request');
    expect(input).toMatch(/"number":\s*12/);
  });

  it('names a call of render_html mcp__loom__render_html, its HTML whole', async () => {
    const conversation = await withLoomTools('loom-claude-code-page-');

    const { ended, events } = await conversation.say('Call Loom\'s render_html tool with title "Numbers" and html <ul><li>One</li><li>Two</li></ul><p>END</p>. Do nothing else, then reply with one word: done.');
    expect(ended).toBe('run-settled');

    const input = lastInputOf(events, 'mcp__loom__render_html');
    expect(renderedPage(input)).toEqual({ title: 'Numbers', html: expect.stringMatching(/One[^]*Two[^]*END/) });
    expect(events.some((e) => e.type === 'approval-asked')).toBe(false);
  });
});
