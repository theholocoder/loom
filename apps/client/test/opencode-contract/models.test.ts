// The opt-in real OpenCode contract suite, for models and Effort: Loom's
// ACP adapter reads the user's own OpenCode's `model` and `effort` config
// options and switches them, as seam A's stand-in assumes. Skipped unless
// LOOM_OPENCODE_CONTRACT=1. It sends no prompt, so spends nothing; it leaves
// one empty session in the user's OpenCode, in a throwaway repository.
import { describe, expect, it, onTestFinished } from 'vitest';
import type { AgentEvent } from '../../src/main/agents/adapter';
import type { AgentConfig } from '../../src/shared/api';
import { gitRepository, sessionIn } from '../agent-contract';
import { enabled, openCode } from './local';

describe.skipIf(!enabled)('real OpenCode: model and Effort config options', () => {
  it('offers its models as provider/model, and switches to one taking Effort levels and to one of its levels', async () => {
    const dir = gitRepository('loom-opencode-models-');
    const configs: AgentConfig[] = [];
    const agent = await openCode().open(sessionIn(dir, (event: AgentEvent) => void (event.type === 'config' && configs.push(event.config))));
    onTestFinished(() => void agent.close());

    const first = configs.at(-1)!;
    expect(first.models.length).toBeGreaterThan(0);
    for (const model of first.models) expect(model.id).toMatch(/^[^/]+\/.+/);
    expect(first.models.map((m) => m.id)).toContain(first.model);

    // Any model taking Effort levels will do: switch to it, then to its last level that isn't the default.
    let switched: AgentConfig | undefined;
    for (const { id } of first.models) {
      await agent.configure({ model: id });
      if (configs.at(-1)!.efforts.length > 0) {
        switched = configs.at(-1);
        break;
      }
    }
    if (!switched) return; // the user's providers have no model with Effort levels
    expect(switched.efforts).toContain('default');
    expect(switched.effort).toBe('default');
    const level = switched.efforts.filter((e) => e !== 'default').at(-1)!;
    await agent.configure({ effort: level });
    expect(configs.at(-1)).toMatchObject({ model: switched.model, effort: level });
  });

  it('offers its primary agents, switches to one, and keeps it in a resumed session', async () => {
    const dir = gitRepository('loom-opencode-primary-agents-');
    const configs: AgentConfig[] = [];
    const options = sessionIn(dir, (event: AgentEvent) => void (event.type === 'config' && configs.push(event.config)));
    const adapter = openCode();
    const agent = await adapter.open(options);
    const first = configs.at(-1)!;
    const other = first.primaryAgents!.find((a) => a.id !== first.primaryAgent)!;
    await agent.configure({ primaryAgent: other.id });
    expect(configs.at(-1)!.primaryAgent).toBe(other.id);
    await agent.close();

    const resumed = await adapter.open({ ...options, resume: agent.id });
    onTestFinished(() => void resumed.close());
    expect(configs.at(-1)!.primaryAgent).toBe(other.id);
  });
});
