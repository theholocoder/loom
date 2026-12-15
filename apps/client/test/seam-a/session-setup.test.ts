import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { git, startMain, tempDir, tempMachine, waitFor, type MainHarness, type Machine } from './harness';
import type { EnvironmentStatus, Session, SessionSetup } from '../../src/shared/api';

const ready = (envs: EnvironmentStatus[]) => envs.find((e) => e.id === 'native')?.agents?.some((a) => a.state === 'ready') === true;
const signedIn = [{ id: 'anthropic', name: 'Anthropic', connections: [{ type: 'api' }] }];

function machineWithClone(): { machine: Machine; origin: string; checkout: string } {
  const machine = tempMachine();
  machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, acp: { turns: [] } });
  const origin = machine.gitOrigin('billing-api');
  return { machine, origin, checkout: machine.gitClone(origin, 'billing-api') };
}

async function withProject(machine: Machine, checkout: string, userDataDir?: string) {
  const main = await startMain({ machine, userDataDir });
  await waitFor(main.api, 'environments', ready);
  const project = await main.api.invoke('projects.link', { path: checkout });
  return { main, project };
}

const session = (id: number, check: (s: Session) => boolean) => (sessions: Session[]) => {
  const found = sessions.find((s) => s.id === id);
  return !!found && check(found);
};

/** Each setup the Sessions topic showed, in order, once for each change, `undefined` once it is gone. */
function recordSetups(main: MainHarness): () => Array<SessionSetup | undefined> {
  const seen: Array<SessionSetup | undefined> = [];
  main.api.subscribe('sessions', (sessions) => {
    const setup = sessions.length ? sessions[0]!.setup : undefined;
    if (JSON.stringify(seen.at(-1)) !== JSON.stringify(setup)) seen.push(setup);
  });
  return () => seen.slice(1);
}

describe('starting a Session from the New Session form', () => {
  it('opens it at once, Working with its prompt, then fetches origin, creates its worktree and starts its agent, each step shown as it goes', async () => {
    const { machine, checkout } = machineWithClone();
    const { main, project } = await withProject(machine, checkout);
    const setups = recordSetups(main);

    const started = await main.api.invoke('sessions.start', { projectId: project.id, workingCopy: 'worktree', prompt: 'Fix the login bug' });

    expect(started).toMatchObject({
      status: 'working',
      branch: 'loom/fix-login-bug',
      setup: {
        steps: [
          { kind: 'fetch', state: 'running' },
          { kind: 'worktree', state: 'waiting', branch: 'loom/fix-login-bug' },
          { kind: 'agent', state: 'waiting' },
        ],
      },
    });
    expect(await main.api.invoke('sessions.list')).toMatchObject([{ id: started.id, status: 'working' }]);
    const transcript = await waitFor(main.api, 'transcript', (items) => items.length > 0, { sessionId: started.id });
    expect(transcript[0]).toMatchObject({ kind: 'user', text: 'Fix the login bug' });

    const path = `${machine.home}/loom/worktrees/billing-api/fix-login-bug`;
    await waitFor(main.api, 'sessions', session(started.id, (s) => !s.setup && s.workingCopy.path === path));
    expect(setups()).toEqual([
      {
        steps: [
          { kind: 'fetch', state: 'done' },
          { kind: 'worktree', state: 'running', branch: 'loom/fix-login-bug' },
          { kind: 'agent', state: 'waiting' },
        ],
      },
      {
        steps: [
          { kind: 'fetch', state: 'done' },
          { kind: 'worktree', state: 'done', branch: 'loom/fix-login-bug' },
          { kind: 'agent', state: 'running' },
        ],
      },
      undefined,
    ]);
    expect(git(path, 'symbolic-ref', '--short', 'HEAD')).toBe('loom/fix-login-bug');
    await waitFor(main.api, 'sessions', session(started.id, (s) => s.status === 'waiting'));
    expect(machine.acpMessages().filter((m) => m.message.method === 'session/new').map((m) => m.message.params?.cwd)).toEqual([path]);
  });

  it('names the branch made, once a taken name got a suffix', async () => {
    const { machine, checkout } = machineWithClone();
    git(checkout, 'branch', 'loom/fix-it');
    const { main, project } = await withProject(machine, checkout);
    const setups = recordSetups(main);

    const started = await main.api.invoke('sessions.start', { projectId: project.id, workingCopy: 'worktree', prompt: 'Fix it' });

    await waitFor(main.api, 'sessions', session(started.id, (s) => !s.setup));
    expect(setups().map((setup) => setup?.steps[1])).toContainEqual({ kind: 'worktree', state: 'running', branch: 'loom/fix-it-2' });
    expect((await main.api.invoke('sessions.list'))[0]).toMatchObject({ branch: 'loom/fix-it-2' });
  });

  it("goes on with the checkout's refs when origin can't be fetched, saying why on the fetch step", async () => {
    const { machine, checkout } = machineWithClone();
    git(checkout, 'remote', 'set-url', 'origin', join(machine.folder('gone'), 'billing-api.git'));
    const { main, project } = await withProject(machine, checkout);
    const setups = recordSetups(main);

    const started = await main.api.invoke('sessions.start', { projectId: project.id, workingCopy: 'worktree', prompt: 'Fix it offline' });

    await waitFor(main.api, 'sessions', session(started.id, (s) => !s.setup));
    expect(setups()[0]?.steps[0]).toEqual({ kind: 'fetch', state: 'done', unfetched: expect.stringContaining("the repository wasn't found") });
    expect(existsSync(`${machine.home}/loom/worktrees/billing-api/fix-it-offline`)).toBe(true);
  });

  it('has nothing to fetch in a Project with no origin, nor for a local branch', async () => {
    const machine = tempMachine();
    machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, acp: { turns: [] } });
    const checkout = machine.gitRepo('notes');
    git(checkout, 'switch', '--quiet', '-c', 'main');
    machine.commit(checkout, 'README.md', '# notes\n');
    git(checkout, 'branch', 'drafts');
    const { main, project } = await withProject(machine, checkout);

    const fresh = await main.api.invoke('sessions.start', { projectId: project.id, workingCopy: 'worktree', prompt: 'Tidy up' });
    await waitFor(main.api, 'sessions', session(fresh.id, (s) => s.setup?.steps[0]?.kind !== 'fetch'));
    const existing = await main.api.invoke('sessions.start', { projectId: project.id, workingCopy: 'worktree', existing: { branch: { name: 'drafts', remote: false } }, prompt: 'Finish the drafts' });

    expect(existing.setup?.steps.map((step) => step.kind)).toEqual(['worktree', 'agent']);
    await waitFor(main.api, 'sessions', (sessions) => sessions.every((s) => !s.setup));
  });

  it('only starts the agent of a checkout Session', async () => {
    const { machine, checkout } = machineWithClone();
    const { main, project } = await withProject(machine, checkout);

    const started = await main.api.invoke('sessions.start', { projectId: project.id, workingCopy: 'checkout', prompt: 'Fix it here' });

    expect(started.setup).toEqual({ steps: [{ kind: 'agent', state: 'running' }] });
    await waitFor(main.api, 'sessions', session(started.id, (s) => !s.setup && s.status === 'waiting'));
  });

  it('keeps on the form what is wrong before any git work: a bad branch name, nothing made', async () => {
    const { machine, checkout } = machineWithClone();
    const { main, project } = await withProject(machine, checkout);

    await expect(main.api.invoke('sessions.start', { projectId: project.id, workingCopy: 'worktree', branch: 'bad..name', prompt: 'Go' })).rejects.toThrow('"bad..name" can\'t be a branch name');
    expect(await main.api.invoke('sessions.list')).toEqual([]);
  });
});

describe('a Session whose setup failed', () => {
  /** A Session started on a branch another worktree has checked out, which its worktree can't be created on. */
  async function failedStart(userDataDir?: string) {
    const { machine, checkout } = machineWithClone();
    const elsewhere = machine.folder('elsewhere');
    git(checkout, 'worktree', 'add', '--quiet', '-b', 'feature/busy', elsewhere);
    const { main, project } = await withProject(machine, checkout, userDataDir);
    const started = await main.api.invoke('sessions.start', { projectId: project.id, workingCopy: 'worktree', existing: { branch: { name: 'feature/busy', remote: false } }, prompt: 'Carry on' });
    return { machine, checkout, main, project, started, elsewhere };
  }

  it('turns the failing step red with the error, Waiting on it until the user discards it', async () => {
    const { main, started, elsewhere } = await failedStart();

    const [failed] = await waitFor(main.api, 'sessions', session(started.id, (s) => s.status === 'waiting' && s.setup?.steps.some((step) => step.state === 'failed') === true));

    expect(failed).toMatchObject({
      status: 'waiting',
      waitingReason: 'error',
      unread: true,
      setup: { steps: [{ kind: 'worktree', state: 'failed', branch: 'feature/busy', error: `"feature/busy" is checked out in ${elsewhere}; work there instead` }, { kind: 'agent', state: 'waiting' }] },
    });
    await expect(main.api.invoke('sessions.send', { id: started.id, prompt: 'More' })).rejects.toThrow("This Session couldn't be set up");
    await expect(main.api.invoke('sessions.archive', { id: started.id })).rejects.toThrow("This Session couldn't be set up");
    await expect(main.api.invoke('terminals.open', { sessionId: started.id, cols: 80, rows: 24 })).rejects.toThrow('still being set up');
    await expect(main.api.invoke('sessions.snooze', { id: started.id, until: Date.now() + 60_000 })).rejects.toThrow("This Session couldn't be set up");
  });

  it('is discarded once when asked twice at once', async () => {
    const { main, started } = await failedStart();
    await waitFor(main.api, 'sessions', session(started.id, (s) => s.status === 'waiting' && s.setup?.steps.some((step) => step.state === 'failed') === true));

    await Promise.all([main.api.invoke('sessions.discardSetup', { id: started.id }), main.api.invoke('sessions.delete', { id: started.id })]);

    expect(await main.api.invoke('sessions.list')).toEqual([]);
  });

  it('is discarded with its Project', async () => {
    const { main, project, started } = await failedStart();
    await waitFor(main.api, 'sessions', session(started.id, (s) => s.status === 'waiting' && s.setup?.steps.some((step) => step.state === 'failed') === true));

    expect(await main.api.invoke('projects.remove', { id: project.id })).toEqual({ removed: true });

    expect(await main.api.invoke('sessions.list')).toEqual([]);
  });

  it("doesn't share a worktree with another Session being set up", async () => {
    const { machine, checkout } = machineWithClone();
    git(checkout, 'worktree', 'add', '--quiet', '-b', 'feature/busy', machine.folder('elsewhere'));
    const { main, project } = await withProject(machine, checkout);
    const failed = await main.api.invoke('sessions.start', { projectId: project.id, workingCopy: 'worktree', existing: { branch: { name: 'feature/busy', remote: false } }, prompt: 'Carry on' });
    await waitFor(main.api, 'sessions', session(failed.id, (s) => s.status === 'waiting'));
    const other = await main.api.invoke('sessions.start', { projectId: project.id, workingCopy: 'worktree', existing: { branch: { name: 'feature/busy', remote: false } }, prompt: 'Carry on too' });
    await waitFor(main.api, 'sessions', session(other.id, (s) => s.status === 'waiting'));

    await main.api.invoke('sessions.discardSetup', { id: failed.id });

    expect((await main.api.invoke('sessions.list')).map((s) => s.id)).toEqual([other.id]);
  });

  it('leaves nothing behind once discarded: no Session, no worktree, not after a restart either', async () => {
    const userDataDir = tempDir('loom-setup-');
    const { machine, checkout, main, started } = await failedStart(userDataDir);
    await waitFor(main.api, 'sessions', session(started.id, (s) => s.status === 'waiting' && s.setup?.steps.some((step) => step.state === 'failed') === true));

    await main.api.invoke('sessions.discardSetup', { id: started.id });

    expect(await main.api.invoke('sessions.list')).toEqual([]);
    expect(git(checkout, 'worktree', 'list', '--porcelain')).not.toContain('loom/worktrees');
    expect(existsSync(`${machine.home}/loom/worktrees/billing-api/feature-busy`)).toBe(false);
    await main.close();
    const again = await startMain({ machine, userDataDir });
    expect(await again.api.invoke('sessions.list')).toEqual([]);
  });

  it('is discarded by Delete too', async () => {
    const { main, started } = await failedStart();
    await waitFor(main.api, 'sessions', session(started.id, (s) => s.status === 'waiting' && s.setup?.steps.some((step) => step.state === 'failed') === true));

    expect(await main.api.invoke('sessions.delete', { id: started.id })).toEqual({ deleted: true });

    expect(await main.api.invoke('sessions.list')).toEqual([]);
  });

  it('is gone when Loom starts again without it being discarded', async () => {
    const userDataDir = tempDir('loom-setup-');
    const { machine, main, started } = await failedStart(userDataDir);
    await waitFor(main.api, 'sessions', session(started.id, (s) => s.status === 'waiting' && s.setup?.steps.some((step) => step.state === 'failed') === true));
    await main.close();

    const again = await startMain({ machine, userDataDir });

    expect(await again.api.invoke('sessions.list')).toEqual([]);
  });

  it('is undone at once when started with sessions.create, as a Lead starts one, which rejects with the error', async () => {
    const { machine, checkout } = machineWithClone();
    git(checkout, 'worktree', 'add', '--quiet', '-b', 'feature/busy', machine.folder('elsewhere'));
    const { main, project } = await withProject(machine, checkout);

    await expect(main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', existing: { branch: { name: 'feature/busy', remote: false } }, prompt: 'Go' })).rejects.toThrow('is checked out in');
    expect(await main.api.invoke('sessions.list')).toEqual([]);
  });

  it("can't be discarded while its setup is going, nor once it is set up", async () => {
    const { machine, checkout } = machineWithClone();
    const { main, project } = await withProject(machine, checkout);

    const started = await main.api.invoke('sessions.start', { projectId: project.id, workingCopy: 'worktree', prompt: 'Fix it' });

    await expect(main.api.invoke('sessions.discardSetup', { id: started.id })).rejects.toThrow('still being set up');
    await waitFor(main.api, 'sessions', session(started.id, (s) => !s.setup));
    await expect(main.api.invoke('sessions.discardSetup', { id: started.id })).rejects.toThrow('set up already');
  });
});
