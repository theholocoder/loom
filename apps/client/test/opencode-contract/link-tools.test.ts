// The opt-in real OpenCode contract suite, for Loom's link tools: the user's
// own OpenCode, given Loom's MCP server (the built bridge, run as `mcp`),
// reports a call of `link_merge_request` as seam A's stand-in does: a tool
// call of its own, or one its Code Mode script made, named in the script's
// ended call. Skipped unless LOOM_OPENCODE_CONTRACT=1; needs the bridge built
// (`pnpm bridge:build`). It spends two prompts of the user's default model, in
// a throwaway git repository.
import { describe, expect, it } from 'vitest';
import type { AgentEvent } from '../../src/main/agents/adapter';
import { isRenderTool, renderedPage } from '../../src/main/sessions/pages';
import { conversation, loomTools, sessionIn } from '../agent-contract';
import { enabled, openCode } from './local';

const withLoomTools = (prefix: string) => conversation(prefix, (dir, onEvent) => openCode().open({ ...sessionIn(dir, onEvent), loomTools: loomTools() }));

const toolEvents = (events: AgentEvent[]) => events.filter((e): e is Extract<AgentEvent, { type: 'tool-started' | 'tool-updated' }> => e.type === 'tool-started' || e.type === 'tool-updated');

const RENDER_A_LONG_PAGE =
  'Call Loom\'s render_html tool once, with title "Numbers" and as html an <ol> of 400 items, <li>Item 1 of the long list</li> to <li>Item 400 of the long list</li>, one per line, then <p>END</p>. If you can call it from a script, build the html there with a loop; otherwise write the items out by hand only up to Item 5, then "Item 400" and END. Do nothing else, then reply with one word: done.';

describe.skipIf(!enabled)('real OpenCode: link tools', () => {
  it('reports a call of link_merge_request, directly or from a Code Mode script', async () => {
    const loom = await withLoomTools('loom-opencode-link-');

    const { ended, events } = await loom.say("Link Merge request 12 to this Loom session with Loom's link_merge_request tool. Do nothing else, then reply with one word: done.");
    expect(ended).toBe('run-settled');

    const tools = toolEvents(events);
    const direct = tools.some((e) => /^loom[_.]link_merge_request$/.test(e.title ?? '') && /"number":\s*12/.test(e.input ?? ''));
    const scripted = tools.flatMap((e) => e.scriptCalls ?? []).some((c) => c.name === 'loom.link_merge_request' && c.status === 'completed' && /"number":\s*12/.test(c.input ?? ''));
    expect(direct || scripted).toBe(true);
    expect(events.some((e) => e.type === 'approval-asked')).toBe(false);
  });

  it('reports a call of render_html whole, directly or from a Code Mode script', async () => {
    const loom = await withLoomTools('loom-opencode-page-');

    const { ended, events } = await loom.say(RENDER_A_LONG_PAGE);
    expect(ended).toBe('run-settled');

    const tools = toolEvents(events);
    const direct = tools.filter((e) => /^loom[_.]render_html$/.test(e.title ?? '')).map((e) => renderedPage(tools.findLast((t) => t.toolCallId === e.toolCallId && t.input !== undefined)?.input));
    const scripted = tools.flatMap((e) => e.scriptCalls ?? []).filter((c) => isRenderTool(c.name) && c.status === 'completed').map((c) => renderedPage(c.input));
    const page = [...direct, ...scripted].find((p) => p !== undefined);
    expect(page?.title).toBe('Numbers');
    expect(page?.html).toMatch(/Item 1\b[^]*Item 400\b[^]*END/);
    expect(events.some((e) => e.type === 'approval-asked')).toBe(false);
  });
});
