import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentConfig } from '../../src/shared/api';
import { claudeCode, enabled, local, sessionIn } from './local';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

function checkout(): string {
  const dir = mkdtempSync(join(tmpdir(), 'loom-claude-code-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  execFileSync('git', ['init', '--quiet', dir]);
  return dir;
}

describe.skipIf(!enabled)('real Claude Code: starting a session', () => {
  it("offers its models with their Effort levels, and its commands with the Project's own, before any prompt", async () => {
    const dir = checkout();
    mkdirSync(join(dir, '.claude', 'commands'), { recursive: true });
    writeFileSync(join(dir, '.claude', 'commands', 'loom-contract.md'), '---\ndescription: A contract command\n---\nSay hi $ARGUMENTS\n');

    const offer = await claudeCode().probe(local, dir);

    expect(offer.models.length).toBeGreaterThan(0);
    const current = offer.models.filter((m) => m.default);
    expect(current).toHaveLength(1);
    expect(current[0]!.efforts).toContain('default');
    expect(offer.commands).toContainEqual(expect.objectContaining({ kind: 'command', name: 'loom-contract' }));
  });

  it('switches the model, then one of its Effort levels', async () => {
    const configs: AgentConfig[] = [];
    const agent = await claudeCode().open(sessionIn(checkout(), (event) => void (event.type === 'config' && configs.push(event.config))));
    cleanups.push(() => agent.close());

    let switched: AgentConfig | undefined;
    for (const { id } of configs.at(-1)!.models.filter((m) => m.id !== configs.at(-1)!.model)) {
      await agent.configure({ model: id });
      if (configs.at(-1)!.efforts.some((e) => e !== 'default')) {
        switched = configs.at(-1);
        break;
      }
    }
    if (!switched) return;
    const level = switched.efforts.filter((e) => e !== 'default').at(-1)!;
    await agent.configure({ effort: level });
    expect(configs.at(-1)).toMatchObject({ model: switched.model, effort: level });
  });
});
