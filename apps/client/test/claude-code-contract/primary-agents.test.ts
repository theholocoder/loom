import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentEvent } from '../../src/main/agents/adapter';
import type { AgentConfig } from '../../src/shared/api';
import { claudeCode, enabled, sessionIn } from './local';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

describe.skipIf(!enabled)('real Claude Code: primary agents', () => {
  it('starts on a custom agent, following its instructions, and again when resumed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'loom-claude-code-primary-agents-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    execFileSync('git', ['init', '--quiet', dir]);
    mkdirSync(join(dir, '.claude', 'agents'), { recursive: true });
    writeFileSync(join(dir, '.claude', 'agents', 'pirate.md'), '---\nname: pirate\ndescription: Talks like a pirate\n---\nEvery reply you give must begin with the word ARRR.\n');
    const configs: AgentConfig[] = [];
    let said = '';
    let settle!: (event: AgentEvent) => void;
    const ended = new Promise<AgentEvent>((resolve) => (settle = resolve));
    const options = sessionIn(dir, (event) => {
      if (event.type === 'config') configs.push(event.config);
      if (event.type === 'text-delta') said += event.text;
      if (event.type === 'run-settled' || event.type === 'run-failed') settle(event);
    });
    const adapter = claudeCode();
    const agent = await adapter.open({ ...options, primaryAgent: 'pirate' });
    expect(configs.at(-1)).toMatchObject({ primaryAgent: 'pirate', primaryAgents: expect.arrayContaining([{ id: 'pirate', name: 'pirate', description: 'Talks like a pirate' }]) });
    await agent.configure({ model: 'haiku' });
    agent.prompt({ text: 'How are you?', files: [] });
    expect((await ended).type).toBe('run-settled');
    expect(said).toContain('ARRR');
    await agent.close();

    const resumed = await adapter.open({ ...options, primaryAgent: 'pirate', resume: agent.id });
    cleanups.push(() => resumed.close());
    expect(configs.at(-1)!.primaryAgent).toBe('pirate');
  });
});
