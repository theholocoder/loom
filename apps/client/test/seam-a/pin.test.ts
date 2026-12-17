import { describe, expect, it } from 'vitest';
import { startMain, tempDir, tempMachine, waitFor, type AcpTurn } from './harness';
import type { EnvironmentStatus, Session } from '../../src/shared/api';

const ready = (envs: EnvironmentStatus[]) => envs.find((e) => e.id === 'native')?.agents?.some((a) => a.state === 'ready') === true;
const signedIn = [{ id: 'anthropic', name: 'Anthropic', connections: [{ type: 'api' }] }];

async function waitingSession(turns: AcpTurn[] = [{ chunks: ['Done.'] }], userDataDir?: string) {
  const machine = tempMachine();
  machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, acp: { turns } });
  const checkout = machine.gitRepo('billing-api');
  const main = await startMain({ machine, userDataDir });
  await waitFor(main.api, 'environments', ready);
  const project = await main.api.invoke('projects.link', { path: checkout });
  const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Go' });
  await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting'));
  return { main, machine, id };
}

const session = (id: number, check: (s: Session) => boolean) => (sessions: Session[]) => {
  const found = sessions.find((s) => s.id === id);
  return !!found && check(found);
};

describe('a pinned Session', () => {
  it('stays pinned after a restart, until unpinned', async () => {
    const userDataDir = tempDir('loom-pin-');
    const { main, machine, id } = await waitingSession(undefined, userDataDir);
    await main.api.invoke('sessions.pin', { id, pinned: true });
    await waitFor(main.api, 'sessions', session(id, (s) => s.pinned === true));
    await main.close();

    const again = await startMain({ machine, userDataDir });
    expect((await again.api.invoke('sessions.list')).find((s) => s.id === id)?.pinned).toBe(true);
    await again.api.invoke('sessions.pin', { id, pinned: false });
    await waitFor(again.api, 'sessions', session(id, (s) => s.pinned === undefined));
  });

  it('stays pinned while it works, and is unpinned once archived, staying so when reopened', async () => {
    const { main, id } = await waitingSession([{ chunks: ['Done.'] }, { chunks: ['Again.'] }, { chunks: ['Back.'] }]);
    await main.api.invoke('sessions.pin', { id, pinned: true });
    await main.api.invoke('sessions.send', { id, prompt: 'More' });
    await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting' && s.pinned === true));

    await main.api.invoke('sessions.archive', { id });
    await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'archived' && s.pinned === undefined));
    await expect(main.api.invoke('sessions.pin', { id, pinned: true })).rejects.toThrow("An archived Session can't be pinned.");

    await main.api.invoke('sessions.unarchive', { id });
    await waitFor(main.api, 'sessions', session(id, (s) => s.status !== 'archived'));
    expect((await main.api.invoke('sessions.list')).find((s) => s.id === id)?.pinned).toBeUndefined();
  });
});
