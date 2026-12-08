// The opt-in real OpenCode contract suite, for Loom's link tools: the user's
// own OpenCode, given Loom's MCP server (the built bridge, run as `mcp`),
// reports a call of `link_merge_request` as seam A's stand-in does: a tool
// call of its own, or one its Code Mode script made, named in the script's
// ended call. Skipped unless LOOM_OPENCODE_CONTRACT=1; needs the bridge built
// (`pnpm bridge:build`). It spends two prompts of the user's default model, in
// a throwaway git repository.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { AcpAdapter } from '../../src/main/agents/acp-adapter';
import type { AgentEvent } from '../../src/main/agents/adapter';
import { OPENCODE_ACP } from '../../src/main/agents/opencode';
import { bridgeBinaryPath } from '../../src/main/environments/bridge-path';
import { isRenderTool, renderedPage } from '../../src/main/sessions/pages';
import { DEFAULT_APPROVALS } from '../../src/shared/api';
import { local } from './local';

const enabled = process.env.LOOM_OPENCODE_CONTRACT === '1';
const bridge = bridgeBinaryPath(fileURLToPath(new URL('../../../../bridge/dist', import.meta.url)));

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

const RENDER_A_LONG_PAGE =
  'Call Loom\'s render_html tool once, with title "Numbers" and as html an <ol> of 400 items, <li>Item 1 of the long list</li> to <li>Item 400 of the long list</li>, one per line, then <p>END</p>. If you can call it from a script, build the html there with a loop; otherwise write the items out by hand only up to Item 5, then "Item 400" and END. Do nothing else, then reply with one word: done.';

describe.skipIf(!enabled)('real OpenCode: link tools', () => {
  it('reports a call of link_merge_request, directly or from a Code Mode script', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'loom-opencode-link-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    execFileSync('git', ['-C', dir, '-c', 'user.name=Dev', '-c', 'user.email=dev@example.com', '-c', 'commit.gpgsign=false', 'init', '--quiet', '--initial-branch=main']);
    const events: AgentEvent[] = [];
    let settle!: (event: AgentEvent) => void;
    const ended = new Promise<AgentEvent>((resolve) => (settle = resolve));
    const agent = await new AcpAdapter(OPENCODE_ACP, '0.0.0-contract').open({
      environment: local,
      workingCopy: dir,
      tempDir: tmpdir(),
      approvals: DEFAULT_APPROVALS,
      loomTools: { command: bridge, args: ['mcp'] },
      onEvent: (event) => {
        events.push(event);
        if (event.type === 'run-settled' || event.type === 'run-failed' || event.type === 'closed') settle(event);
      },
    });
    cleanups.push(() => agent.close());

    agent.prompt({ text: "Link Merge request 12 to this Loom session with Loom's link_merge_request tool. Do nothing else, then reply with one word: done.", files: [] });
    expect((await ended).type).toBe('run-settled');

    const tools = events.filter((e): e is Extract<AgentEvent, { type: 'tool-started' | 'tool-updated' }> => e.type === 'tool-started' || e.type === 'tool-updated');
    const direct = tools.some((e) => /^loom[_.]link_merge_request$/.test(e.title ?? '') && /"number":\s*12/.test(e.input ?? ''));
    const scripted = tools.flatMap((e) => e.scriptCalls ?? []).some((c) => c.name === 'loom.link_merge_request' && c.status === 'completed' && /"number":\s*12/.test(c.input ?? ''));
    expect(direct || scripted).toBe(true);
  });

  it('reports a call of render_html whole, directly or from a Code Mode script', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'loom-opencode-page-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    execFileSync('git', ['-C', dir, '-c', 'user.name=Dev', '-c', 'user.email=dev@example.com', '-c', 'commit.gpgsign=false', 'init', '--quiet', '--initial-branch=main']);
    const events: AgentEvent[] = [];
    let settle!: (event: AgentEvent) => void;
    const ended = new Promise<AgentEvent>((resolve) => (settle = resolve));
    const agent = await new AcpAdapter(OPENCODE_ACP, '0.0.0-contract').open({
      environment: local,
      workingCopy: dir,
      tempDir: tmpdir(),
      approvals: DEFAULT_APPROVALS,
      loomTools: { command: bridge, args: ['mcp'] },
      onEvent: (event) => {
        events.push(event);
        if (event.type === 'run-settled' || event.type === 'run-failed' || event.type === 'closed') settle(event);
      },
    });
    cleanups.push(() => agent.close());

    agent.prompt({ text: RENDER_A_LONG_PAGE, files: [] });
    expect((await ended).type).toBe('run-settled');

    const tools = events.filter((e): e is Extract<AgentEvent, { type: 'tool-started' | 'tool-updated' }> => e.type === 'tool-started' || e.type === 'tool-updated');
    const direct = tools.filter((e) => /^loom[_.]render_html$/.test(e.title ?? '')).map((e) => renderedPage(tools.findLast((t) => t.toolCallId === e.toolCallId && t.input !== undefined)?.input));
    const scripted = tools.flatMap((e) => e.scriptCalls ?? []).filter((c) => isRenderTool(c.name) && c.status === 'completed').map((c) => renderedPage(c.input));
    const page = [...direct, ...scripted].find((p) => p !== undefined);
    expect(page?.title).toBe('Numbers');
    expect(page?.html).toMatch(/Item 1\b[^]*Item 400\b[^]*END/);
  });
});
