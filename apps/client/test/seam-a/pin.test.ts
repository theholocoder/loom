import { describe, expect, it } from 'vitest';
import { machineWith, session, startMain, tempDir, waitFor, waitingSession } from './harness';

describe('a pinned Session', () => {
  it('stays pinned after a restart, until unpinned', async () => {
    const userDataDir = tempDir('loom-pin-');
    const { machine, checkout } = machineWith({ turns: [{ chunks: ['Done.'] }] });
    const { main, id } = await waitingSession(machine, checkout, { userDataDir });
    await main.api.invoke('sessions.pin', { id, pinned: true });
    await waitFor(main.api, 'sessions', session(id, (s) => s.pinned === true));
    await main.close();

    const again = await startMain({ machine, userDataDir });
    expect((await again.api.invoke('sessions.list')).find((s) => s.id === id)?.pinned).toBe(true);
    await again.api.invoke('sessions.pin', { id, pinned: false });
    await waitFor(again.api, 'sessions', session(id, (s) => s.pinned === undefined));
  });

  it('stays pinned while it works, and is unpinned once archived, staying so when reopened', async () => {
    const { machine, checkout } = machineWith({ turns: [{ chunks: ['Done.'] }, { chunks: ['Again.'] }, { chunks: ['Back.'] }] });
    const { main, id } = await waitingSession(machine, checkout);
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
