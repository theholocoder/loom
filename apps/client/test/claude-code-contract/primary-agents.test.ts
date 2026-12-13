import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import type { AgentEvent } from '../../src/main/agents/adapter';
import type { AgentConfig } from '../../src/shared/api';
import { gitRepository } from '../agent-contract';
import { claudeCode, enabled, sessionIn } from './local';

describe.skipIf(!enabled)('real Claude Code: primary agents', () => {
  it('starts on a custom agent, following its instructions, and again when resumed', async () => {
    const dir = gitRepository('loom-claude-code-primary-agents-');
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
    onTestFinished(() => resumed.close());
    expect(configs.at(-1)!.primaryAgent).toBe('pirate');
  });
});
