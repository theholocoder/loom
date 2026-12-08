import { describe, expect, it } from 'vitest';
import { startMain, tempMachine, waitFor, type Machine, type OpencodeScript } from './harness';
import type { EnvironmentStatus, Session } from '../../src/shared/api';

const ready = (envs: EnvironmentStatus[]) => envs.find((e) => e.id === 'native')?.agents?.some((a) => a.state === 'ready') === true;
const signedIn = [{ id: 'anthropic', name: 'Anthropic', connections: [{ type: 'api' }] }];

const commands: NonNullable<OpencodeScript['commands']> = [
  { name: 'review', description: 'review changes [commit|branch|pr], defaults to uncommitted' },
  { name: 'hello' },
];
const skills: NonNullable<OpencodeScript['skills']> = [
  { id: 'tdd', name: 'tdd', description: 'Test-driven development.' },
  { id: 'grill-me', name: 'grill-me' },
];

/** A machine with a ready OpenCode offering `commands` and `skills`, and a git checkout. */
function machineWith(script: Partial<OpencodeScript> = {}): { machine: Machine; checkout: string } {
  const machine = tempMachine();
  machine.installOpencode({
    version: 'opencode v2.1.4',
    integrations: signedIn,
    models: [{ providerID: 'opencode', id: 'pulse-free', name: 'Pulse Free' }],
    commands,
    skills,
    acp: { turns: [] },
    ...script,
  });
  return { machine, checkout: machine.gitRepo('billing-api') };
}

async function withProject(machine: Machine, checkout: string) {
  const main = await startMain({ machine });
  await waitFor(main.api, 'environments', ready);
  const project = await main.api.invoke('projects.link', { path: checkout });
  return { main, project };
}

describe("the agent's commands and skills before a Session exists", () => {
  it("lists the commands and skills OpenCode offers in the Project's checkout", async () => {
    const { machine, checkout } = machineWith();
    const { main, project } = await withProject(machine, checkout);

    const listed = await main.api.invoke('projects.commands', { id: project.id });

    expect(listed).toEqual([
      { kind: 'command', name: 'review', description: 'review changes [commit|branch|pr], defaults to uncommitted' },
      { kind: 'command', name: 'hello' },
      { kind: 'skill', name: 'tdd', description: 'Test-driven development.', source: 'personal' },
      { kind: 'skill', name: 'grill-me', source: 'personal' },
    ]);
    const asked = machine.opencodeRequests().filter((r) => r.path === '/api/command' || r.path === '/api/skill');
    expect(asked).toEqual([
      { method: 'GET', path: '/api/command', directory: checkout },
      { method: 'GET', path: '/api/skill', directory: checkout },
    ]);
  });

  it("says where each skill comes from: the Project's own, the user's, or the agent's", async () => {
    const machine = tempMachine();
    const checkout = machine.gitRepo('billing-api');
    machine.installOpencode({
      version: 'opencode v2.1.4',
      integrations: signedIn,
      models: [{ providerID: 'opencode', id: 'pulse-free', name: 'Pulse Free' }],
      skills: [
        { id: 'release', name: 'release', path: `${checkout}/.agents/skills/release/SKILL.md` },
        { id: 'tdd', name: 'tdd', path: '/home/dev/.agents/skills/tdd/SKILL.md' },
        { id: 'opencode', name: 'OpenCode', path: 'skill://opencode/SKILL.md' },
        { id: 'neighbour', name: 'neighbour', path: `${checkout}-other/.agents/skills/neighbour/SKILL.md` },
      ],
      acp: { turns: [] },
    });
    const { main, project } = await withProject(machine, checkout);

    expect(await main.api.invoke('projects.commands', { id: project.id })).toEqual([
      { kind: 'skill', name: 'release', source: 'project' },
      { kind: 'skill', name: 'tdd', source: 'personal' },
      { kind: 'skill', name: 'OpenCode', source: 'built-in' },
      { kind: 'skill', name: 'neighbour', source: 'personal' },
    ]);
  });

  it('asks OpenCode once per checkout, with its models, until the agent is checked again', async () => {
    const { machine, checkout } = machineWith();
    const { main, project } = await withProject(machine, checkout);

    await main.api.invoke('projects.models', { id: project.id });
    await main.api.invoke('projects.commands', { id: project.id });
    await main.api.invoke('projects.commands', { id: project.id });
    expect(machine.opencodeRequests().filter((r) => r.path === '/api/skill')).toHaveLength(1);
    expect(machine.opencodeRequests().filter((r) => r.path === '/api/model')).toHaveLength(1);

    await main.api.invoke('environments.detect');
    await main.api.invoke('projects.commands', { id: project.id });
    expect(machine.opencodeRequests().filter((r) => r.path === '/api/skill')).toHaveLength(2);
  });

  it('asks OpenCode again when asked for them fresh, listing the skills added since', async () => {
    const { machine, checkout } = machineWith();
    const { main, project } = await withProject(machine, checkout);
    await main.api.invoke('projects.commands', { id: project.id });

    const added = { id: 'release', name: 'release' };
    machine.installOpencode({
      version: 'opencode v2.1.4',
      integrations: signedIn,
      models: [{ providerID: 'opencode', id: 'pulse-free', name: 'Pulse Free' }],
      commands,
      skills: [...skills, added],
      acp: { turns: [] },
    });
    const listed = await main.api.invoke('projects.commands', { id: project.id, fresh: true });

    expect(listed.map((c) => c.name)).toEqual(['review', 'hello', 'tdd', 'grill-me', 'release']);
    // What was asked fresh is kept: asked again without `fresh`, it lists the same.
    expect((await main.api.invoke('projects.commands', { id: project.id })).map((c) => c.name)).toContain('release');
    expect(machine.opencodeRequests().filter((r) => r.path === '/api/skill')).toHaveLength(2);
  });

  it('still lists the models, and no commands, when OpenCode lists no commands or skills', async () => {
    const { machine, checkout } = machineWith({ commands: undefined, skills: undefined, noCatalog: true });
    const { main, project } = await withProject(machine, checkout);

    expect(await main.api.invoke('projects.models', { id: project.id })).toHaveLength(1);
    expect(await main.api.invoke('projects.commands', { id: project.id })).toEqual([]);
  });
});

describe('the Subagents a message can mention', () => {
  it("lists those OpenCode offers in the Project's checkout, not the agents it keeps for itself", async () => {
    const { machine, checkout } = machineWith({
      subagents: [
        { id: 'build', description: 'The default agent.', mode: 'primary' },
        { id: 'explore', description: 'Explores the code.', mode: 'subagent' },
        { id: 'reviewer', mode: 'all' },
        { id: 'secret', mode: 'subagent', hidden: true },
      ],
    });
    const { main, project } = await withProject(machine, checkout);

    expect(await main.api.invoke('projects.subagentTypes', { id: project.id })).toEqual([
      { name: 'explore', mention: '@explore', description: 'Explores the code.' },
      { name: 'reviewer', mention: '@reviewer' },
    ]);
    expect(machine.opencodeRequests()).toContainEqual({ method: 'GET', path: '/api/agent', directory: checkout });
  });

  it('fails when OpenCode cannot list them, its models still listed', async () => {
    const { machine, checkout } = machineWith({ noCatalog: true });
    const { main, project } = await withProject(machine, checkout);

    await expect(main.api.invoke('projects.subagentTypes', { id: project.id })).rejects.toThrow('/api/agent');
    expect(await main.api.invoke('projects.models', { id: project.id })).toHaveLength(1);
  });
});

const session = (id: number, check: (s: Session) => boolean) => (sessions: Session[]) => {
  const found = sessions.find((s) => s.id === id);
  return !!found && check(found);
};

describe("without Claude Code installed", () => {
  it("lists OpenCode's Subagents, and only fails to list Claude Code's", async () => {
    const { machine, checkout } = machineWith({ subagents: [{ id: 'explore', mode: 'subagent' }] });
    const { main, project } = await withProject(machine, checkout);

    expect((await main.api.invoke('projects.subagentTypes', { id: project.id })).map((t) => t.name)).toEqual(['explore']);
    await expect(main.api.invoke('projects.subagentTypes', { id: project.id, agent: 'Claude Code' })).rejects.toThrow();
  });
});

describe("a Session's commands", () => {
  it('are the commands its agent announces over ACP', async () => {
    const { machine, checkout } = machineWith();
    const { main, project } = await withProject(machine, checkout);

    const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Hi' });

    const found = (await waitFor(main.api, 'sessions', session(id, (s) => s.agentCommands !== undefined))).find((s) => s.id === id)!;
    expect(found.agentCommands).toEqual([
      { kind: 'command', name: 'review', description: 'review changes [commit|branch|pr], defaults to uncommitted' },
      { kind: 'command', name: 'hello' },
      { kind: 'command', name: 'compact', description: 'Compact the session' },
    ]);
  });
});
