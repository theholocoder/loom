import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { exec, isNotFound } from '../../src/main/environments/exec';
import type { Agent } from '../../src/main/agents/registry';
import { Machine, startMain, tempMachine, waitFor } from './harness';
import type { EnvironmentStatus } from '../../src/shared/api';

const native = (envs: EnvironmentStatus[]) => envs.find((e) => e.id === 'native');
const openCode = (envs: EnvironmentStatus[]) => native(envs)?.agents?.find((a) => a.name === 'OpenCode');
const checked = (envs: EnvironmentStatus[]) => {
  const agents = native(envs)?.agents;
  return !!agents?.length && agents.every((a) => !a.checking && a.state !== 'unknown');
};

const signedIn = [
  { id: 'anthropic', name: 'Anthropic', connections: [{ type: 'api' }] },
  { id: 'openai', name: 'OpenAI', connections: [] },
];
const signedOut = [
  { id: 'anthropic', name: 'Anthropic', connections: [] },
  { id: 'openai', name: 'OpenAI', connections: [] },
];

async function detectedAtStartup(machine: Machine) {
  const main = await startMain({ readUsage: true, machine });
  const envs = await waitFor(main.api, 'environments', checked);
  return { main, agent: openCode(envs)! };
}

describe('detecting OpenCode at startup', () => {
  it('reports OpenCode ready when it is recent enough and signed in to a provider', async () => {
    const machine = new Machine();
    machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn });

    const { agent } = await detectedAtStartup(machine);

    expect(agent).toMatchObject({ name: 'OpenCode', state: 'ready', version: '2.1.4' });
  });

  it('reports OpenCode missing when it is not on the PATH', async () => {
    const { agent } = await detectedAtStartup(new Machine());

    expect(agent).toMatchObject({ name: 'OpenCode', state: 'missing' });
    expect(agent.version).toBeUndefined();
  });

  it('reports OpenCode unsupported when it is older than 2.1.4', async () => {
    const machine = new Machine();
    machine.installOpencode({ version: 'opencode v2.1.3', integrations: signedIn });

    const { agent } = await detectedAtStartup(machine);

    expect(agent).toMatchObject({ state: 'unsupported', version: '2.1.3' });
  });

  it('refuses V1 OpenCode', async () => {
    const machine = new Machine();
    machine.installOpencode({ version: '1.19.4', integrations: signedIn });

    const { agent } = await detectedAtStartup(machine);

    expect(agent).toMatchObject({ state: 'unsupported', version: '1.19.4' });
  });

  it('accepts versions newer than the minimum', async () => {
    const machine = new Machine();
    machine.installOpencode({ version: 'opencode v2.10.0', integrations: signedIn });

    const { agent } = await detectedAtStartup(machine);

    expect(agent).toMatchObject({ state: 'ready', version: '2.10.0' });
  });

  it('reports OpenCode signed out when no integration has a connection', async () => {
    const machine = new Machine();
    machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedOut });

    const { agent } = await detectedAtStartup(machine);

    expect(agent).toMatchObject({ state: 'signed-out', version: '2.1.4' });
  });

  it('only runs `opencode --version`, a `serve --stdio` probe and its usage list on a private server, never `auth list` or `models`', async () => {
    const machine = new Machine();
    machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn });

    await detectedAtStartup(machine);

    const invocations = machine.opencodeInvocations();
    // Reading its sessions' usage (ADR 0012) starts no shared background service either.
    const [usage, others] = [invocations.filter((argv) => argv[0] === 'api'), invocations.filter((argv) => argv[0] !== 'api')];
    expect(others.map((argv) => argv.slice(0, 2))).toEqual([['--version'], ['serve', '--stdio']]);
    expect(usage.every((argv) => argv[1] === '--standalone' && argv[2] === 'session.list')).toBe(true);
  });

  it.each(['opencode v2.1.3', '1.19.4'])('never probes an unsupported OpenCode (%s) nor reads its usage, and says to update it', async (version) => {
    const machine = new Machine();
    machine.installOpencode({ version, integrations: signedIn, sessionList: true });
    const { main } = await detectedAtStartup(machine);
    const { id } = await main.api.invoke('projects.link', { path: machine.gitRepo('billing-api') });
    const tooOld = /OpenCode (2\.1\.3|1\.19\.4) is too old\. Install OpenCode 2\.1\.4 or later, then Reload\./;

    await expect(main.api.invoke('projects.models', { id, agent: 'OpenCode' })).rejects.toThrow(tooOld);
    await expect(main.api.invoke('projects.commands', { id, agent: 'OpenCode' })).rejects.toThrow(tooOld);
    await expect(main.api.invoke('projects.subagentTypes', { id, agent: 'OpenCode' })).rejects.toThrow(tooOld);
    await main.api.invoke('usage.read');
    await waitFor(main.api, 'usage', ({ counting }) => !counting);

    expect(machine.opencodeInvocations()).toEqual([['--version']]);
  });

  it("reports an OpenCode that can't lock its database unsupported, and says to use it from Windows", async () => {
    const machine = new Machine();
    machine.installOpencode({ version: 'opencode v2.5.1', serveCrash: '(unknown) { [cause]: SQLiteError: locking protocol at run (bun:sqlite:318:19) }' });
    const { main, agent } = await detectedAtStartup(machine);
    const { id } = await main.api.invoke('projects.link', { path: machine.gitRepo('billing-api') });
    const unlockable = /OpenCode can't lock its database here.*WSL 1.*Windows Environment/;

    expect(agent).toMatchObject({ state: 'unsupported', version: '2.5.1', error: expect.stringMatching(unlockable) });
    await expect(main.api.invoke('projects.models', { id, agent: 'OpenCode' })).rejects.toThrow(unlockable);
  });

  it("doesn't ask agents that aren't installed for their usage or billing, nor log it", async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    onTestFinished(() => error.mockRestore());
    const { main } = await detectedAtStartup(new Machine());

    await main.api.invoke('usage.read');
    await waitFor(main.api, 'usage', ({ counting }) => !counting);

    expect(error).not.toHaveBeenCalled();
  });

  it('probes OpenCode and reads its usage once it was updated and checked again', async () => {
    const machine = new Machine();
    machine.installOpencode({ version: '1.19.4' });
    const { main } = await detectedAtStartup(machine);
    const { id } = await main.api.invoke('projects.link', { path: machine.gitRepo('billing-api') });
    const models = [{ providerID: 'opencode', id: 'pulse-free', name: 'Pulse Free', context: 128_000 }];
    machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, sessionList: true, models });

    await main.api.invoke('environments.reload', { id: 'native' });
    await main.api.invoke('usage.read');
    await waitFor(main.api, 'usage', ({ counting }) => !counting);

    expect(await main.api.invoke('projects.models', { id, agent: 'OpenCode' })).toMatchObject([{ id: 'opencode/pulse-free' }]);
    expect(machine.opencodeInvocations().some((argv) => argv[0] === 'api')).toBe(true);
  });

  it("finds OpenCode on the login shell's PATH, which the launcher's PATH lacks", async () => {
    const machine = new Machine();
    const miseBin = machine.binDir('mise-installs');
    machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn }, miseBin);
    machine.addToShellPath(miseBin);

    const { agent } = await detectedAtStartup(machine);

    expect(agent.state).toBe('ready');
  });
});

describe('re-checking OpenCode', () => {
  it('detects again when asked, as Settings does when it opens', async () => {
    const machine = new Machine();
    const { main } = await detectedAtStartup(machine);
    machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn });

    await main.api.invoke('environments.detect');

    expect(openCode(await main.api.invoke('environments.list'))).toMatchObject({ state: 'ready', checking: false });
  });

  // Native Windows has no login shell to re-read.
  it.skipIf(process.platform === 'win32')('picks up a changed shell PATH only after Environment Reload', async () => {
    const machine = new Machine();
    const { main } = await detectedAtStartup(machine);
    const newBin = machine.binDir('newly-installed');
    machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn }, newBin);
    machine.addToShellPath(newBin);

    await main.api.invoke('environments.detect');
    expect(openCode(await main.api.invoke('environments.list'))?.state).toBe('missing');

    await main.api.invoke('environments.reload', { id: 'native' });
    expect(openCode(await main.api.invoke('environments.list'))?.state).toBe('ready');
  });

  it.skipIf(process.platform === 'win32')("reports that the Environment came from the user's login shell", async () => {
    const main = await startMain();

    const envs = await waitFor(main.api, 'environments', (e) => native(e)?.shellEnvironment !== undefined);

    expect(native(envs)?.shellEnvironment).toBe('interactive');
  });
});

describe('several agents', () => {
  /** An agent found by running `beta --version`, offering one model and one command in every checkout. */
  const beta = (probed: string[] = []): Agent => ({
    name: 'Beta',
    adapter: { name: 'Beta', open: () => Promise.reject(new Error('Beta runs no Session here')) },
    detect: async (call) => {
      try {
        const { path } = await exec(call, 'beta', ['--version'], 10_000);
        return { name: 'Beta', state: 'ready', version: '1.0.0', path };
      } catch (error) {
        if (isNotFound(error)) return { name: 'Beta', state: 'missing' };
        throw error;
      }
    },
    probeCheckout: async (_call, directory) => {
      probed.push(directory);
      return { models: [{ id: 'beta/one', name: 'Beta One' }], primaryAgents: [], commands: [{ kind: 'command', name: 'beta-review' }] };
    },
  });
  const allChecked = (envs: EnvironmentStatus[]) => {
    const agents = native(envs)?.agents;
    return !!agents?.length && agents.every((a) => !a.checking && a.state !== 'unknown');
  };

  it('reports a status for each agent, one missing not holding up the other', async () => {
    const machine = tempMachine();
    machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn });
    const main = await startMain({ machine, otherAgents: [beta()] });

    const envs = await waitFor(main.api, 'environments', allChecked);

    expect(native(envs)?.agents).toMatchObject([
      { name: 'OpenCode', state: 'ready', version: '2.1.4', checking: false },
      { name: 'Claude Code', state: 'missing', checking: false },
      { name: 'Beta', state: 'missing', checking: false },
    ]);
  });

  // Native Windows has no login shell to re-read.
  it.skipIf(process.platform === 'win32')('checks every agent again on Reload', async () => {
    const machine = tempMachine();
    machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn });
    const main = await startMain({ machine, otherAgents: [beta()] });
    await waitFor(main.api, 'environments', allChecked);
    const newBin = machine.binDir('newly-installed');
    machine.installEditor('beta', newBin);
    machine.addToShellPath(newBin);

    await main.api.invoke('environments.reload', { id: 'native' });

    expect(native(await main.api.invoke('environments.list'))?.agents).toMatchObject([
      { name: 'OpenCode', state: 'ready', checking: false },
      { name: 'Claude Code', state: 'missing', checking: false },
      { name: 'Beta', state: 'ready', checking: false },
    ]);
  });

  it("asks each agent what it offers in a Project's checkout, and keeps it per agent", async () => {
    const machine = tempMachine();
    machine.installOpencode({
      version: 'opencode v2.1.4',
      integrations: signedIn,
      models: [{ providerID: 'opencode', id: 'pulse-free', name: 'Pulse Free', context: 128_000 }],
    });
    const probed: string[] = [];
    const main = await startMain({ machine, otherAgents: [beta(probed)] });
    await waitFor(main.api, 'environments', allChecked);
    const project = await main.api.invoke('projects.link', { path: machine.gitRepo('billing-api') });

    const openCode = await main.api.invoke('projects.models', { id: project.id });
    const betaModels = await main.api.invoke('projects.models', { id: project.id, agent: 'Beta' });
    const betaCommands = await main.api.invoke('projects.commands', { id: project.id, agent: 'Beta' });

    expect(openCode.map((m) => m.id)).toEqual(['opencode/pulse-free']);
    expect(betaModels).toEqual([{ id: 'beta/one', name: 'Beta One' }]);
    expect(betaCommands).toEqual([{ kind: 'command', name: 'beta-review' }]);
    expect(probed).toHaveLength(1);
  });
});
