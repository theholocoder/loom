import { describe, expect, it } from 'vitest';
import { startMain, tempMachine, waitFor } from './harness';
import { ready, signedIn, models, machineWith, start, waiting } from './usage';

describe('usage per Project', () => {
  it('keeps two Projects of the same name apart', async () => {
    const machine = tempMachine();
    machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, models, acp: { turns: [{ chunks: ['Done.'], tokens: { inputTokens: 100, outputTokens: 0 } }] } });
    const work = machine.gitRepo('work/loom');
    const fork = machine.gitRepo('fork/loom');
    for (const repo of [work, fork]) machine.commit(repo, 'README.md', '# loom\n');
    const main = await startMain({ readUsage: true, machine });
    await waitFor(main.api, 'environments', ready);
    const first = await main.api.invoke('projects.link', { path: work });
    const second = await main.api.invoke('projects.link', { path: fork });
    for (const [projectId, prompt] of [[first.id, 'One'], [second.id, 'Two'], [second.id, 'Three']] as const) {
      const { id } = await main.api.invoke('sessions.create', { projectId, workingCopy: 'checkout', prompt });
      await waiting(main, id);
    }

    const dashboard = await main.api.invoke('usage.dashboard', { days: 7 });

    expect(dashboard.perPlace).toEqual([
      { key: `project:${second.id}`, projectId: second.id, label: 'loom', color: second.color, tokens: 200 },
      { key: `project:${first.id}`, projectId: first.id, label: 'loom', color: first.color, tokens: 100 },
    ]);
    expect(dashboard.perDay.at(-1)!.byPlace).toEqual({ [`project:${first.id}`]: 100, [`project:${second.id}`]: 200 });
  });

  it('leaves the Sessions of a Project switched off the Dashboard out of the top Sessions, still counting their usage', async () => {
    const machine = tempMachine();
    machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, models, acp: { turns: [{ chunks: ['Done.'], tokens: { inputTokens: 100, outputTokens: 0 } }] } });
    const shown = machine.gitRepo('work/loom');
    const hidden = machine.gitRepo('work/docs');
    for (const repo of [shown, hidden]) machine.commit(repo, 'README.md', '# repo\n');
    const main = await startMain({ readUsage: true, machine });
    await waitFor(main.api, 'environments', ready);
    const first = await main.api.invoke('projects.link', { path: shown });
    const second = await main.api.invoke('projects.link', { path: hidden });
    const ids: number[] = [];
    for (const projectId of [first.id, second.id]) {
      const { id } = await main.api.invoke('sessions.create', { projectId, workingCopy: 'checkout', prompt: 'Go' });
      await waiting(main, id);
      ids.push(id);
    }

    await main.api.invoke('projects.edit', { id: second.id, offDashboard: true });

    const dashboard = await main.api.invoke('usage.dashboard', { days: 7 });
    expect(dashboard.topSessions.map((s) => s.sessionId)).toEqual([ids[0]]);
    expect(dashboard.tokens).toBe(200);
  });

  it('lists the top Sessions of a Project switched off the Dashboard again once it is removed, as removed Projects show on their own', async () => {
    const { machine, checkout } = machineWith([{ chunks: ['Done.'], tokens: { inputTokens: 100, outputTokens: 0 } }]);
    const { main, project } = await start(machine, checkout);
    const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Fix the login bug' });
    await waiting(main, id);
    await main.api.invoke('projects.edit', { id: project.id, offDashboard: true });
    await main.api.invoke('projects.remove', { id: project.id });

    const dashboard = await main.api.invoke('usage.dashboard', { days: 7 });
    expect(dashboard.topSessions).toMatchObject([{ sessionId: id, projectRemoved: true }]);
  });

  it('keeps a removed Project’s usage, marked removed', async () => {
    const { machine, checkout } = machineWith([{ chunks: ['Done.'], tokens: { inputTokens: 100, outputTokens: 0 } }]);
    const { main, project } = await start(machine, checkout);
    const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Fix the login bug' });
    await waiting(main, id);
    await main.api.invoke('projects.remove', { id: project.id });

    const dashboard = await main.api.invoke('usage.dashboard', { days: 7 });

    expect(dashboard.perPlace).toEqual([{ key: `project:${project.id}`, projectId: project.id, label: 'loom', color: project.color, tokens: 100, removed: true }]);
    expect(dashboard.topSessions).toMatchObject([{ sessionId: id, title: 'Fix the login bug', project: 'loom', projectRemoved: true }]);
  });

  it('names and colours a Project as it is now, renamed and recoloured since its usage', async () => {
    const { machine, checkout } = machineWith([{ chunks: ['Done.'], tokens: { inputTokens: 100, outputTokens: 0 } }]);
    const { main, project } = await start(machine, checkout);
    const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Fix the login bug' });
    await waiting(main, id);

    await main.api.invoke('projects.edit', { id: project.id, name: 'Loom app', color: 'magenta' });

    const dashboard = await main.api.invoke('usage.dashboard', { days: 7 });
    expect(dashboard.perPlace).toEqual([{ key: `project:${project.id}`, projectId: project.id, label: 'Loom app', color: 'magenta', tokens: 100 }]);
    expect(dashboard.topSessions).toMatchObject([{ sessionId: id, project: 'Loom app' }]);
  });
});
