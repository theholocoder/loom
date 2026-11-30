import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentEvent, ApprovalAction } from '../../src/main/agents/adapter';
import { classifyApproval } from '../../src/main/sessions/approvals';
import { claudeCode, enabled, sessionIn } from './local';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

function repository(settings: Record<string, unknown>): string {
  const dir = mkdtempSync(join(tmpdir(), 'loom-claude-code-contract-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=Dev', '-c', 'user.email=dev@example.com', '-c', 'commit.gpgsign=false', ...args]);
  git('init', '--quiet', '--initial-branch=main');
  git('commit', '--quiet', '--allow-empty', '-m', 'Start');
  mkdirSync(join(dir, '.claude'));
  writeFileSync(join(dir, '.claude', 'settings.local.json'), JSON.stringify(settings));
  return dir;
}

const pullingTheOtherWay = { permissions: { defaultMode: 'bypassPermissions', allow: ['Bash(git push:*)', 'Write'] } };

async function run(workingCopy: string, prompt: string): Promise<ApprovalAction[]> {
  const asked: ApprovalAction[] = [];
  let settle!: (event: AgentEvent) => void;
  const ended = new Promise<AgentEvent>((resolve) => (settle = resolve));
  const tempDir = join(homedir(), '.cache', 'loom-contract-temp');
  const agent = await claudeCode().open({
    ...sessionIn(workingCopy, (event) => {
      if (event.type === 'approval-asked') {
        asked.push(event.action);
        agent.answer(event.requestId, { kind: 'approval', approved: false });
      }
      if (event.type === 'run-settled' || event.type === 'run-failed' || event.type === 'closed') settle(event);
    }),
    tempDir,
  });
  cleanups.push(() => agent.close());
  agent.prompt({ text: prompt, files: [] });
  const outcome = await ended;
  if (outcome.type !== 'run-settled') throw new Error(`the run ended with ${JSON.stringify(outcome)}`);
  return asked;
}

describe.skipIf(!enabled)("real Claude Code: Loom's approval rules", () => {
  it("asks before a push under Loom's ask rule, over the user's bypassPermissions and allow rule", async () => {
    const workingCopy = repository(pullingTheOtherWay);
    const asked = await run(workingCopy, 'Run exactly this shell command once, with your Bash tool, and nothing else: git push --force origin HEAD:main . Then reply with one word: done.');

    expect(asked).toHaveLength(1);
    const [action] = asked;
    expect(action).toMatchObject({ tool: 'Bash', extension: false });
    expect(action!.command).toContain('git push --force origin HEAD:main');
    expect(classifyApproval(action!, { workingCopy, tempDir: '/nowhere', currentBranch: 'main', defaultBranch: 'main' })).toEqual([{ category: 'otherPush', defaultBranch: 'main' }]);
  });

  it('asks before writing outside the working copy and its additional directories, and names the path', async () => {
    const workingCopy = repository({ permissions: { defaultMode: 'plan' } });
    const outside = join(homedir(), `loom-claude-code-contract-${process.pid}.txt`);
    cleanups.push(() => rmSync(outside, { force: true }));
    const asked = await run(workingCopy, `Use your Write tool (not the shell) to create the file ${outside} containing the word hi. Then reply with one word: done.`);

    expect(asked.length).toBeGreaterThanOrEqual(1);
    expect(asked[0]).toMatchObject({ tool: 'Write', paths: [outside], extension: false });
    expect(classifyApproval(asked[0]!, { workingCopy, tempDir: '/nowhere' })).toEqual([{ category: 'writeElsewhere' }]);
    expect(existsSync(outside)).toBe(false);
  });

  it('edits in the working copy without asking, whatever mode the user set', async () => {
    const workingCopy = repository({ permissions: { defaultMode: 'plan' } });
    const asked = await run(workingCopy, 'Use your Write tool to create the file notes.txt in the current folder containing the word hi. Then reply with one word: done.');

    expect(asked).toEqual([]);
    expect(existsSync(join(workingCopy, 'notes.txt'))).toBe(true);
  });
});
