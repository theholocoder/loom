import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ResumeRefused, type AgentEvent } from '../../src/main/agents/adapter';
import { claudeCode, enabled, sessionIn } from './local';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

describe.skipIf(!enabled)('real Claude Code: resuming a conversation', () => {
  it('takes up a conversation in a new process by its id, and turns down one it does not know', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'loom-claude-code-resume-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    execFileSync('git', ['init', '--quiet', dir]);
    let settle!: (event: AgentEvent) => void;
    const ended = new Promise<AgentEvent>((resolve) => (settle = resolve));
    const options = sessionIn(dir, (event) => {
      if (event.type === 'run-settled' || event.type === 'run-failed') settle(event);
    });
    const adapter = claudeCode();
    const first = await adapter.open(options);
    first.prompt({ text: 'Reply with one word: ok.', files: [] });
    expect((await ended).type).toBe('run-settled');
    await first.close();

    const resumed = await adapter.open({ ...options, resume: first.id });
    cleanups.push(() => resumed.close());

    expect(resumed.id).toBe(first.id);
    await expect(adapter.open({ ...options, resume: '00000000-0000-4000-8000-000000000000' })).rejects.toBeInstanceOf(ResumeRefused);
  });
});
