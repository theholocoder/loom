// The opt-in real OpenCode contract suite, for commands: the user's own
// OpenCode announces its commands over ACP once a session is up, the
// Project's own among them, as seam A's stand-in assumes. Skipped unless
// LOOM_OPENCODE_CONTRACT=1. It sends no prompt, so spends nothing; it leaves
// one empty session in the user's OpenCode, in a throwaway repository.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import type { AgentEvent } from '../../src/main/agents/adapter';
import type { AgentCommand } from '../../src/shared/api';
import { gitRepository, sessionIn } from '../agent-contract';
import { enabled, openCode } from './local';

describe.skipIf(!enabled)('real OpenCode: commands', () => {
  it("announces its commands once a session is up, the Project's own among them", async () => {
    const dir = gitRepository('loom-opencode-commands-');
    mkdirSync(join(dir, '.opencode', 'command'), { recursive: true });
    writeFileSync(join(dir, '.opencode', 'command', 'loom-contract.md'), '---\ndescription: A contract command\n---\nSay hi $ARGUMENTS\n');
    let announced: AgentCommand[] | undefined;
    const agent = await openCode().open(sessionIn(dir, (event: AgentEvent) => void (event.type === 'commands' && (announced = event.commands))));
    onTestFinished(() => agent.close());

    const deadline = Date.now() + 10_000;
    while (!announced && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
    expect(announced).toContainEqual({ kind: 'command', name: 'loom-contract', description: 'A contract command' });
    expect(announced?.map((c) => c.name)).toContain('compact');
  });
});
