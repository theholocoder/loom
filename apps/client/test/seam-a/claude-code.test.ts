import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { localWrapper, WRAPPER_CACHE_FOLDER, type WrapperPlatform } from '../../src/main/agents/claude-agent-acp';
import type { AgentStatus, EnvironmentStatus } from '../../src/shared/api';
import { Machine, standInWrapper, standInWrapperScript, startMain, tempDir, tempMachine, waitFor, type StandInWrapper } from './harness';

const windows = process.platform === 'win32';
const platform: WrapperPlatform = windows ? 'windows-x64' : 'linux-x64';
const binaryName = windows ? 'claude-agent-acp.exe' : 'claude-agent-acp';

const claudeCode = (envs: EnvironmentStatus[], id = 'native') => envs.find((e) => e.id === id)?.agents?.find((a) => a.name === 'Claude Code');
const checked = (id = 'native') => (envs: EnvironmentStatus[]) => {
  const agent = claudeCode(envs, id);
  return !!agent && !agent.checking && agent.state !== 'unknown';
};

const loomData = (home: string, os: 'linux' | 'windows' = windows ? 'windows' : 'linux') => (os === 'windows' ? join(home, 'AppData/Local/loom') : join(home, '.local/share/loom'));
const installedWrapper = (home: string, version = '0.113.0', name = binaryName) => join(loomData(home), 'claude-agent-acp', version, name);

async function detected(machine: Machine, options: { claudeWrapper?: Pick<StandInWrapper, 'release' | 'source'>; userDataDir?: string } = {}) {
  const main = await startMain({ machine, ...options });
  const seen: AgentStatus[] = [];
  main.api.subscribe('environments', (envs) => {
    const agent = claudeCode(envs);
    if (agent) seen.push(agent);
  });
  const envs = await waitFor(main.api, 'environments', checked());
  return { main, agent: claudeCode(envs)!, seen };
}

describe('detecting Claude Code', () => {
  it('reports Claude Code missing, with the version to install, when it is not on the PATH', async () => {
    const { agent } = await detected(new Machine());

    expect(agent).toMatchObject({ name: 'Claude Code', state: 'missing', minVersion: '2.1.332' });
  });

  it('reports Claude Code unsupported when it is older than 2.1.332', async () => {
    const machine = new Machine();
    machine.installClaude({ version: '2.1.331', signedIn: true });

    const { agent } = await detected(machine);

    expect(agent).toMatchObject({ state: 'unsupported', version: '2.1.331', minVersion: '2.1.332' });
  });

  it('reports Claude Code signed out when `claude auth status` says so, and installs nothing', async () => {
    const machine = new Machine();
    machine.installClaude({ version: '2.1.332', signedIn: false });
    const wrapper = standInWrapper();

    const { agent } = await detected(machine, { claudeWrapper: wrapper });

    expect(agent).toMatchObject({ state: 'signed-out', version: '2.1.332' });
    expect(wrapper.downloads).toEqual([]);
    expect(new Set(machine.claudeInvocations().map((args) => args.join(' ')))).toEqual(new Set(['--version', 'auth status --json']));
  });

  it('is ready only once the wrapper is installed, showing it download and copy on the way', async () => {
    const machine = new Machine();
    machine.installClaude({ version: '2.3.0', signedIn: true });
    const wrapper = standInWrapper();

    const { agent, seen } = await detected(machine, { claudeWrapper: wrapper });

    expect(agent).toMatchObject({ state: 'ready', version: '2.3.0', path: expect.stringContaining('claude') });
    expect(readFileSync(installedWrapper(machine.home)).equals(wrapper.binary(platform))).toBe(true);
    if (!windows) expect(statSync(installedWrapper(machine.home)).mode & 0o111).not.toBe(0);
    const installing = seen.filter((a) => a.state === 'installing');
    expect(installing.map((a) => a.install?.step)).toContain('downloading');
    expect(installing.at(-1)?.install?.step).toBe('copying');
    expect(seen.findIndex((a) => a.state === 'ready')).toBeGreaterThan(seen.findIndex((a) => a.state === 'installing'));
  });

  it.skipIf(windows)('runs a local wrapper in place of the pinned one, downloading nothing', async () => {
    const machine = new Machine();
    machine.installClaude({ version: '2.1.332', signedIn: true });
    const userDataDir = tempDir('loom-local-wrapper-');
    const path = join(tempDir('loom-wrapper-'), 'claude-agent-acp');
    writeFileSync(path, standInWrapperScript('local', 'linux-x64'), { mode: 0o755 });

    const { agent } = await detected(machine, { claudeWrapper: await localWrapper(path, userDataDir), userDataDir });

    expect(agent).toMatchObject({ state: 'ready' });
    expect(readFileSync(installedWrapper(machine.home, 'local')).equals(readFileSync(path))).toBe(true);
  });

  it('never installs the Claude Code CLI the release bundles', async () => {
    const machine = new Machine();
    machine.installClaude({ version: '2.1.332', signedIn: true });

    await detected(machine);

    expect(readdirSync(join(loomData(machine.home), 'claude-agent-acp', '0.113.0'))).toEqual([binaryName]);
  });
});

describe('the Claude Code wrapper', () => {
  it('is downloaded once per platform and Loom version, then served from this machine', async () => {
    const machine = tempMachine();
    machine.installClaude({ version: '2.1.332', signedIn: true });
    const userDataDir = tempDir('loom-seam-a-');
    const wrapper = standInWrapper();
    const first = await detected(machine, { claudeWrapper: wrapper, userDataDir });
    await first.main.close();
    const otherMachine = tempMachine();
    otherMachine.installClaude({ version: '2.1.332', signedIn: true });

    const { agent } = await detected(otherMachine, { claudeWrapper: wrapper, userDataDir });

    expect(agent.state).toBe('ready');
    expect(wrapper.downloads).toEqual([wrapper.release.binaries[platform].archive]);
    expect(existsSync(installedWrapper(otherMachine.home))).toBe(true);
  });

  it('is downloaded again when the copy on this machine was damaged', async () => {
    const machine = tempMachine();
    machine.installClaude({ version: '2.1.332', signedIn: true });
    const userDataDir = tempDir('loom-seam-a-');
    const wrapper = standInWrapper();
    await (await detected(machine, { claudeWrapper: wrapper, userDataDir })).main.close();
    const cached = join(userDataDir, WRAPPER_CACHE_FOLDER, '0.113.0', platform, binaryName);
    writeFileSync(cached, Buffer.alloc(wrapper.binary(platform).length));
    const otherMachine = tempMachine();
    otherMachine.installClaude({ version: '2.1.332', signedIn: true });

    const { agent } = await detected(otherMachine, { claudeWrapper: wrapper, userDataDir });

    expect(agent.state).toBe('ready');
    expect(wrapper.downloads).toHaveLength(2);
    expect(readFileSync(installedWrapper(otherMachine.home)).equals(wrapper.binary(platform))).toBe(true);
  });

  it("isn't sent again to an Environment that has it", async () => {
    const machine = new Machine();
    machine.installClaude({ version: '2.1.332', signedIn: true });
    const wrapper = standInWrapper();
    const { main } = await detected(machine, { claudeWrapper: wrapper });
    const seen: AgentStatus[] = [];
    main.api.subscribe('environments', (envs) => {
      const agent = claudeCode(envs);
      if (agent) seen.push(agent);
    });

    await main.api.invoke('environments.detect');

    expect(claudeCode(await main.api.invoke('environments.list'))?.state).toBe('ready');
    expect(seen.some((a) => a.state === 'installing')).toBe(false);
    expect(wrapper.downloads).toHaveLength(1);
  });

  it('prunes the older versions, in the Environment and on this machine', async () => {
    const machine = tempMachine();
    machine.installClaude({ version: '2.1.332', signedIn: true });
    const userDataDir = tempDir('loom-seam-a-');
    const older = standInWrapper('0.112.0');
    await (await detected(machine, { claudeWrapper: older, userDataDir })).main.close();
    expect(existsSync(installedWrapper(machine.home, '0.112.0'))).toBe(true);

    await detected(machine, { claudeWrapper: standInWrapper('0.113.0'), userDataDir });

    expect(readdirSync(join(loomData(machine.home), 'claude-agent-acp'))).toEqual(['0.113.0']);
    expect(readdirSync(join(userDataDir, WRAPPER_CACHE_FOLDER))).toEqual(['0.113.0']);
  });

  it('shows a wrapper that is not the one pinned as an error, installs nothing, and is retried on Reload', async () => {
    const machine = new Machine();
    machine.installClaude({ version: '2.1.332', signedIn: true });
    const wrapper = standInWrapper();
    wrapper.tampered = true;

    const { main, agent } = await detected(machine, { claudeWrapper: wrapper });

    expect(agent).toMatchObject({ state: 'error', error: expect.stringContaining('SHA-256') });
    expect(existsSync(installedWrapper(machine.home))).toBe(false);
    expect(readdirSync(join(main.userDataDir, WRAPPER_CACHE_FOLDER, '0.113.0', platform))).toEqual([]);

    wrapper.tampered = false;
    await main.api.invoke('environments.detect');

    expect(claudeCode(await main.api.invoke('environments.list'))?.state).toBe('ready');
    expect(existsSync(installedWrapper(machine.home))).toBe(true);
  });

  it('shows a failed download as an error, and is retried on Reload', async () => {
    const machine = new Machine();
    machine.installClaude({ version: '2.1.332', signedIn: true });
    const wrapper = standInWrapper();
    wrapper.offline = true;

    const { main, agent } = await detected(machine, { claudeWrapper: wrapper });

    expect(agent).toMatchObject({ state: 'error', error: expect.stringContaining('ENOTFOUND') });

    wrapper.offline = false;
    await main.api.invoke('environments.detect');

    expect(claudeCode(await main.api.invoke('environments.list'))?.state).toBe('ready');
  });

  it.skipIf(windows)('is installed in a WSL distro, in its own home, from the one download', async () => {
    const machine = tempMachine();
    machine.installWsl(['Ubuntu']);
    machine.installClaude({ version: '2.1.332', signedIn: true });
    const wrapper = standInWrapper();
    const { main } = await detected(machine, { claudeWrapper: wrapper });
    const seen: AgentStatus[] = [];
    main.api.subscribe('environments', (envs) => {
      const agent = claudeCode(envs, 'wsl:Ubuntu');
      if (agent) seen.push(agent);
    });

    await main.api.invoke('environments.start', { id: 'wsl:Ubuntu' });
    const envs = await waitFor(main.api, 'environments', checked('wsl:Ubuntu'));

    expect(claudeCode(envs, 'wsl:Ubuntu')?.state).toBe('ready');
    expect(seen.filter((a) => a.state === 'installing').at(-1)?.install).toEqual({ step: 'copying', progress: 1 });
    const inDistro = join(loomData(machine.distroHome('Ubuntu'), 'linux'), 'claude-agent-acp', '0.113.0', 'claude-agent-acp');
    expect(readFileSync(inDistro).equals(wrapper.binary('linux-x64'))).toBe(true);
    expect(wrapper.downloads).toHaveLength(1);
  });
});
