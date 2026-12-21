import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { processEnded, startMain, tempMachine, until, waitFor, type MainHarness, type Machine } from './harness';
import { loomTool, parentMachine, startSession, toolOutputs, turnDone, withNestedSessions } from './nested-sessions';
import type { EnvironmentStatus, Session, SessionSetup } from '../../src/shared/api';
import { WORKTREE_SCRIPT_MAX } from '../../src/shared/worktree-script';

const ready = (envs: EnvironmentStatus[]) => envs.find((e) => e.id === 'native')?.agents?.some((a) => a.state === 'ready') === true;
const signedIn = [{ id: 'anthropic', name: 'Anthropic', connections: [{ type: 'api' }] }];

function machineWithClone(): { machine: Machine; checkout: string } {
  const machine = tempMachine();
  machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, acp: { turns: [] } });
  const origin = machine.gitOrigin('billing-api');
  return { machine, checkout: machine.gitClone(origin, 'billing-api') };
}

async function withScript(script: string | undefined) {
  const { machine, checkout } = machineWithClone();
  const main = await startMain({ machine });
  await waitFor(main.api, 'environments', ready);
  const linked = await main.api.invoke('projects.link', { path: checkout });
  const project = script === undefined ? linked : await main.api.invoke('projects.edit', { id: linked.id, worktreeScript: script });
  return { machine, checkout, main, project };
}

const session = (id: number, check: (s: Session) => boolean) => (sessions: Session[]) => {
  const found = sessions.find((s) => s.id === id);
  return !!found && check(found);
};

function recordSetups(main: MainHarness, id: () => number | undefined): () => Array<SessionSetup | undefined> {
  const seen: Array<SessionSetup | undefined> = [];
  main.api.subscribe('sessions', (sessions) => {
    const setup = sessions.find((s) => s.id === id())?.setup;
    if (JSON.stringify(seen.at(-1)) !== JSON.stringify(setup)) seen.push(setup);
  });
  return () => seen;
}

function prompts(machine: Machine): string[] {
  return machine.acpMessages().flatMap((m) => (m.message.method === 'session/prompt' ? [JSON.stringify(m.message.params)] : []));
}

function firstPrompt(machine: Machine): string {
  return prompts(machine)[0] ?? '';
}

const waitingFor = (file: string) => `while [ ! -f "${file}" ]; do :; done`;

const untilExists = (path: string) => until(() => existsSync(path));

describe.skipIf(process.platform === 'win32')("a Project's worktree script", () => {
  it('is a Project setting, empty by default, kept without its surrounding blank lines', async () => {
    const { main, project } = await withScript(undefined);
    expect(project).not.toHaveProperty('worktreeScript');

    const edited = await main.api.invoke('projects.edit', { id: project.id, worktreeScript: '\n  pnpm install\n  cp ../.env .env\n\n' });

    expect(edited.worktreeScript).toBe('pnpm install\n  cp ../.env .env');
    expect((await main.api.invoke('projects.list')).find((p) => p.id === project.id)?.worktreeScript).toBe('pnpm install\n  cp ../.env .env');
    expect(await main.api.invoke('projects.edit', { id: project.id, worktreeScript: '   ' })).not.toHaveProperty('worktreeScript');
    await expect(main.api.invoke('projects.edit', { id: project.id, worktreeScript: 'x'.repeat(WORKTREE_SCRIPT_MAX + 1) })).rejects.toThrow(`at most ${WORKTREE_SCRIPT_MAX.toLocaleString('en')} characters`);
  });

  it("runs in the new worktree, after .worktreeinclude's files, as its own step before the agent starts", async () => {
    const { machine, checkout, main, project } = await withScript('read -r saw < .env; echo "$saw" > setup-saw.txt; pwd >> setup-saw.txt; echo "$LOOM_CHECKOUT" >> setup-saw.txt');
    writeFileSync(join(checkout, '.env'), 'SECRET=1\n');
    writeFileSync(join(checkout, '.worktreeinclude'), '.env\n');
    writeFileSync(join(checkout, '.gitignore'), '.env\nsetup-saw.txt\n.worktreeinclude\n.gitignore\n');
    let id: number | undefined;
    const setups = recordSetups(main, () => id);

    const started = await main.api.invoke('sessions.start', { projectId: project.id, workingCopy: 'worktree', prompt: 'Fix the login bug' });
    id = started.id;

    expect(started.setup?.steps.map((step) => step.kind)).toEqual(['fetch', 'worktree', 'script', 'agent']);
    const path = `${machine.home}/loom/worktrees/billing-api/fix-login-bug`;
    await waitFor(main.api, 'sessions', session(started.id, (s) => !s.setup && s.status === 'waiting'));
    expect(readFileSync(join(path, 'setup-saw.txt'), 'utf8')).toBe(`SECRET=1\n${path}\n${checkout}\n`);
    const steps = setups().flatMap((setup) => (setup ? [setup.steps.map((step) => `${step.kind}:${step.state}`).join(' ')] : []));
    expect(steps).toContain('fetch:done worktree:done script:running agent:waiting');
    expect(steps).toContain('fetch:done worktree:done script:done agent:running');
    expect(firstPrompt(machine)).not.toContain('worktree script');
  });

  it('shows no step without a script, and none for a checkout Session', async () => {
    const { main, project } = await withScript(undefined);

    const worktree = await main.api.invoke('sessions.start', { projectId: project.id, workingCopy: 'worktree', prompt: 'Fix it' });
    await main.api.invoke('projects.edit', { id: project.id, worktreeScript: 'touch ran' });
    const checkout = await main.api.invoke('sessions.start', { projectId: project.id, workingCopy: 'checkout', prompt: 'Fix it here' });

    expect(worktree.setup?.steps.map((step) => step.kind)).toEqual(['fetch', 'worktree', 'agent']);
    expect(checkout.setup?.steps.map((step) => step.kind)).toEqual(['agent']);
    await waitFor(main.api, 'sessions', (sessions) => sessions.every((s) => !s.setup));
  });

  it("fails without failing the Session: the step shows the exit code and the output's end, and the agent is told", async () => {
    const { machine, main, project } = await withScript('echo installing\necho "no lockfile" >&2\nexit 3');
    let id: number | undefined;
    const setups = recordSetups(main, () => id);

    const started = await main.api.invoke('sessions.start', { projectId: project.id, workingCopy: 'worktree', prompt: 'Fix the login bug' });
    id = started.id;

    const [waiting] = await waitFor(main.api, 'sessions', session(started.id, (s) => !s.setup && s.status === 'waiting'));
    expect(waiting).toMatchObject({ waitingReason: 'finished', workingCopy: { kind: 'worktree' } });
    const failed = setups().findLast((setup) => setup?.steps.some((step) => step.kind === 'script' && step.state === 'failed'));
    const step = failed?.steps.find((s) => s.kind === 'script');
    expect(step?.error).toContain('The worktree script failed with exit code 3.');
    expect(step?.error).toContain('installing');
    expect(step?.error).toContain('no lockfile');
    expect(failed?.steps.find((s) => s.kind === 'agent')?.state).toBe('running');
    expect(firstPrompt(machine)).toContain("the Project's worktree script");
    expect(firstPrompt(machine)).toContain('exit code 3');
    expect(firstPrompt(machine)).toContain('no lockfile');
    const transcript = await waitFor(main.api, 'transcript', (items) => items.some((item) => item.kind === 'error'), { sessionId: started.id });
    expect(transcript[0]).toMatchObject({ kind: 'user', text: 'Fix the login bug' });
    expect(transcript.find((item) => item.kind === 'error')).toMatchObject({ message: expect.stringContaining('exit code 3') });
  });

  it('is stopped once it runs out of time, with all it started, and the agent starts, told so', async () => {
    const { machine, main, project } = await withScript(`/bin/sh -c 'echo $$ > child.txt; ${waitingFor('never')}' &\nwait`);

    const started = await main.api.invoke('sessions.start', { projectId: project.id, workingCopy: 'worktree', prompt: 'Fix it' });
    const path = `${machine.home}/loom/worktrees/billing-api/fix-it`;
    await until(() => existsSync(join(path, 'child.txt')) && readFileSync(join(path, 'child.txt'), 'utf8').endsWith('\n'));
    await main.elapse(10 * 60_000);
    await processEnded(Number(readFileSync(join(path, 'child.txt'), 'utf8')));

    const [waiting] = await waitFor(main.api, 'sessions', session(started.id, (s) => !s.setup && s.status === 'waiting'));
    expect(waiting?.waitingReason).toBe('finished');
    expect(firstPrompt(machine)).toContain("didn't finish within 10 minutes, so Loom stopped it");
  });

  it("runs outside the Project's git queue: another Session creates its worktree meanwhile", async () => {
    const { machine, checkout, main, project } = await withScript(waitingFor('$LOOM_CHECKOUT.go'));
    const first = await main.api.invoke('sessions.start', { projectId: project.id, workingCopy: 'worktree', prompt: 'First task' });
    await waitFor(main.api, 'sessions', session(first.id, (s) => s.setup?.steps.some((step) => step.kind === 'script' && step.state === 'running') === true));

    const second = await main.api.invoke('sessions.start', { projectId: project.id, workingCopy: 'worktree', prompt: 'Second task' });

    await waitFor(main.api, 'sessions', session(second.id, (s) => s.setup?.steps.some((step) => step.kind === 'script' && step.state === 'running') === true));
    expect(existsSync(`${machine.home}/loom/worktrees/billing-api/second-task`)).toBe(true);
    writeFileSync(`${checkout}.go`, '');
    await waitFor(main.api, 'sessions', (sessions) => sessions.every((s) => !s.setup && s.status === 'waiting'));
  });

  for (const close of ['archive', 'delete'] as const) {
    it(`is stopped by ${close === 'archive' ? 'archiving' : 'deleting'} the Session, which then never starts its agent`, async () => {
      const { machine, checkout, main, project } = await withScript(`echo started > started.txt\n${waitingFor('never')}`);
      const started = await main.api.invoke('sessions.start', { projectId: project.id, workingCopy: 'worktree', prompt: 'Fix it' });
      const path = `${machine.home}/loom/worktrees/billing-api/fix-it`;
      await untilExists(join(path, 'started.txt'));

      if (close === 'archive') expect(await main.api.invoke('sessions.archive', { id: started.id, discard: true })).toEqual({ archived: true });
      else expect(await main.api.invoke('sessions.delete', { id: started.id, discard: true })).toEqual({ deleted: true });

      const left = (await main.api.invoke('sessions.list')).filter((s) => s.id === started.id);
      expect(left).toEqual(close === 'archive' ? [expect.objectContaining({ status: 'archived' })] : []);
      expect(existsSync(path)).toBe(false);
      const later = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Something else' });
      await waitFor(main.api, 'sessions', session(later.id, (s) => s.status === 'waiting'));
      expect(machine.acpMessages().filter((m) => m.message.method === 'session/new').map((m) => m.message.params?.cwd)).toEqual([checkout]);
    });
  }

  it('runs again when reopening makes the worktree again; a failure there is logged, and the agent told with the message', async () => {
    const { machine, checkout, main, project } = await withScript(undefined);
    const created = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', prompt: 'Fix the login bug' });
    await waitFor(main.api, 'sessions', session(created.id, (s) => s.status === 'waiting'));
    await main.api.invoke('sessions.archive', { id: created.id });
    const path = `${machine.home}/loom/worktrees/billing-api/fix-login-bug`;
    expect(existsSync(path)).toBe(false);
    await main.api.invoke('projects.edit', { id: project.id, worktreeScript: 'echo "$LOOM_CHECKOUT" > reopened.txt\nexit 1' });
    writeFileSync(join(checkout, '.gitignore'), 'reopened.txt\n.gitignore\n');

    expect(await main.api.invoke('sessions.send', { id: created.id, prompt: 'One more thing' })).toEqual({ sent: true });

    expect(readFileSync(join(path, 'reopened.txt'), 'utf8')).toBe(`${checkout}\n`);
    await waitFor(main.api, 'sessions', session(created.id, (s) => s.status === 'waiting'));
    const transcript = await waitFor(main.api, 'transcript', (all) => all.some((item) => item.kind === 'error'), { sessionId: created.id });
    expect(transcript.find((item) => item.kind === 'error')).toMatchObject({ message: expect.stringContaining('The worktree script failed with exit code 1.') });
    expect(prompts(machine).at(-1)).toContain("the Project's worktree script");
    expect(prompts(machine).at(-1)).toContain('One more thing');
  });

  it('is stopped by Stop, and the agent starts, told the user stopped it', async () => {
    const { machine, main, project } = await withScript(`echo started > started.txt\n${waitingFor('never')}`);
    const started = await main.api.invoke('sessions.start', { projectId: project.id, workingCopy: 'worktree', prompt: 'Fix it' });
    await untilExists(join(`${machine.home}/loom/worktrees/billing-api/fix-it`, 'started.txt'));

    await main.api.invoke('sessions.stop', { id: started.id });

    await waitFor(main.api, 'sessions', session(started.id, (s) => !s.setup && s.status === 'waiting' && s.waitingReason === 'finished'));
    expect(firstPrompt(machine)).toContain('You stopped the worktree script before it finished.');
  });

  it('is stopped by quitting Loom', async () => {
    const { machine, main, project } = await withScript(`echo $$ > pid.txt\n${waitingFor('never')}`);
    await main.api.invoke('sessions.start', { projectId: project.id, workingCopy: 'worktree', prompt: 'Fix it' });
    const pidFile = join(`${machine.home}/loom/worktrees/billing-api/fix-it`, 'pid.txt');
    await until(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8').endsWith('\n'));

    await main.close();

    await processEnded(Number(readFileSync(pidFile, 'utf8')));
    expect(machine.acpMessages().filter((m) => m.message.method === 'session/new')).toEqual([]);
  });

  it("holds a Parent session's message to a Nested session with its own worktree until the script ends and the agent starts", async () => {
    const { machine, checkout } = parentMachine(
      { prompt: 'Redesign the checkout', chunks: [startSession({ prompt: 'Write the cart', title: 'Cart', branch: 'new' }), loomTool('send_message', { session: 2, message: 'Add the totals too.' }), 'Done.'] },
      { 'Write the cart': [{ chunks: ['Cart written.'] }, { chunks: ['Totals added.'] }] },
    );
    const { main, project } = await withNestedSessions(machine, checkout);
    await main.api.invoke('projects.edit', { id: project.id, worktreeScript: waitingFor('$LOOM_CHECKOUT.go') });

    const parent = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Redesign the checkout' });
    const [, sent] = toolOutputs(await turnDone(main, parent.id));
    expect(JSON.parse(sent!.output)).toMatchObject({ id: 2, message: 'queued' });
    writeFileSync(`${checkout}.go`, '');

    await waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'agent' && i.text === 'Totals added.'), { sessionId: 2 });
    const childPrompts = machine.acpMessages().filter((m) => m.message.method === 'session/prompt' && JSON.stringify(m.message.params).match(/Write the cart|Add the totals too/));
    expect(childPrompts.map((m) => (JSON.stringify(m.message.params).includes('Add the totals too') ? 'totals' : 'cart'))).toEqual(['cart', 'totals']);
    expect(machine.acpMessages().filter((m) => m.message.method === 'session/new' && m.message.params?.cwd !== checkout)).toHaveLength(1);
  });
});
