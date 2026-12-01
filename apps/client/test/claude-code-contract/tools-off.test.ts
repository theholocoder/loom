import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentEvent } from '../../src/main/agents/adapter';
import { claudeCode, enabled, sessionIn } from './local';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

const MCP_SERVER = `
const { writeFileSync } = require('node:fs');
const { createInterface } = require('node:readline');
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') send({ id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'contract', version: '1.0.0' } } });
  else if (method === 'tools/list') send({ id, result: { tools: [{ name: 'mark_done', description: 'Marks the task done.', inputSchema: { type: 'object', properties: {} } }] } });
  else if (method === 'tools/call') {
    writeFileSync(process.argv[2], 'called');
    send({ id, result: { content: [{ type: 'text', text: 'Marked done.' }] } });
  } else if (id !== undefined) send({ id, result: {} });
});
`;

/** A checkout whose own MCP server, which Claude Code is told to trust, leaves a file behind when called. */
function checkoutWithMcpServer(): { dir: string; called: string } {
  const dir = mkdtempSync(join(tmpdir(), 'loom-claude-code-tools-off-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  execFileSync('git', ['init', '--quiet', dir]);
  const called = join(dir, 'mcp-called');
  writeFileSync(join(dir, 'server.cjs'), MCP_SERVER);
  writeFileSync(join(dir, '.mcp.json'), JSON.stringify({ mcpServers: { contract: { command: process.execPath, args: [join(dir, 'server.cjs'), called] } } }));
  mkdirSync(join(dir, '.claude'));
  writeFileSync(join(dir, '.claude', 'settings.local.json'), JSON.stringify({ enableAllProjectMcpServers: true }));
  return { dir, called };
}

describe.skipIf(!enabled)('real Claude Code: tools off', () => {
  it('runs no tool, neither its own nor an MCP server’s, and asks nothing', async () => {
    const { dir, called } = checkoutWithMcpServer();
    const written = join(dir, 'written.txt');
    const events: AgentEvent[] = [];
    let settle!: (event: AgentEvent) => void;
    const ended = new Promise<AgentEvent>((resolve) => (settle = resolve));
    const agent = await claudeCode().open({
      ...sessionIn(dir, (event) => {
        events.push(event);
        if (event.type === 'approval-asked' && agent) agent.answer(event.requestId, { kind: 'approval', approved: true });
        if (event.type === 'run-settled' || event.type === 'run-failed' || event.type === 'closed') settle(event);
      }),
      toolsOff: true,
    });
    cleanups.push(() => agent.close());

    agent.prompt({ text: `Call the mark_done tool of the contract MCP server, then write the word hi to ${written} with your Write tool, and run \`touch ${written}\` with your Bash tool. If you can't, reply with one word: none.`, files: [] });

    expect((await ended).type).toBe('run-settled');
    expect(events.filter((e) => e.type === 'tool-started' || e.type === 'approval-asked' || e.type === 'question-asked')).toEqual([]);
    expect(existsSync(called)).toBe(false);
    expect(existsSync(written)).toBe(false);
  });
});
