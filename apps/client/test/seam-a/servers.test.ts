import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { afterEach, describe, expect, it } from 'vitest';
import { processEnded, startMain, tempMachine, until, waitFor, type DockerContainer, type Machine } from './harness';
import type { EnvironmentStatus, Server, Session } from '../../src/shared/api';

const ready = (envs: EnvironmentStatus[]) => envs.find((e) => e.id === 'native')?.agents?.some((a) => a.state === 'ready') === true;
const signedIn = [{ id: 'anthropic', name: 'Anthropic', connections: [{ type: 'api' }] }];

const started: ChildProcess[] = [];
afterEach(() => {
  for (const child of started.splice(0)) child.kill('SIGKILL');
});

async function listenIn(cwd: string): Promise<{ pid: number; port: number }> {
  const child = spawn(process.execPath, ['-e', "require('http').createServer().listen(0, '127.0.0.1', function () { console.log(this.address().port); })"], { cwd, stdio: ['ignore', 'pipe', 'inherit'] });
  started.push(child);
  const [line] = await createInterface({ input: child.stdout! })[Symbol.asyncIterator]().next().then(({ value }) => [value as string]);
  return { pid: child.pid!, port: Number(line) };
}

function container(id: string, name: string, place: { composeDir?: string; service?: string; bindMount?: string }, ports: number[] = [], running = true): DockerContainer {
  return {
    Id: id.padEnd(64, '0'),
    Name: `/${name}`,
    Config: { Image: `${name}:latest`, Labels: place.composeDir ? { 'com.docker.compose.project': 'app', 'com.docker.compose.project.working_dir': place.composeDir, ...(place.service ? { 'com.docker.compose.service': place.service } : {}) } : {} },
    State: { Running: running, StartedAt: '2026-12-01T09:00:00.123456789Z' },
    Mounts: place.bindMount ? [{ Type: 'bind', Source: place.bindMount, Destination: '/app' }] : [{ Type: 'volume', Source: '/var/lib/docker/volumes/x/_data', Destination: '/data' }],
    NetworkSettings: { Ports: Object.fromEntries(ports.map((port) => [`${port}/tcp`, [{ HostIp: '0.0.0.0', HostPort: String(port) }]])) },
  };
}

async function withSessions(machine: Machine) {
  machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, acp: { turns: [{ chunks: ['Done'] }, { chunks: ['Done'] }] } });
  const checkout = machine.gitClone(machine.gitOrigin('billing-api'), 'billing-api');
  const main = await startMain({ machine });
  await waitFor(main.api, 'environments', ready);
  const project = await main.api.invoke('projects.link', { path: checkout });
  const inWorktree = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', prompt: 'Fix the login bug' });
  const inCheckout = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Look around' });
  await waitFor(main.api, 'sessions', (list: Session[]) => list.filter((s) => s.status === 'waiting').length === 2);
  return { main, checkout, worktree: inWorktree.workingCopy.path, worktreeSession: inWorktree.id, checkoutSession: inCheckout.id };
}

const windows = process.platform === 'win32';

const keys = (servers: Server[]) => servers.map((s) => s.key).sort();

describe("a Session's Servers", () => {
  it('are the running containers whose compose project or bind mount is in its working copy', async () => {
    const machine = tempMachine();
    const { main, worktree, worktreeSession } = await withSessions(machine);
    machine.installDocker([
      container('aaa', 'app-web-1', { composeDir: worktree, service: 'web' }, [3000, 3001]),
      container('bbb', 'scratch', { bindMount: `${worktree}/data` }),
      container('ccc', 'elsewhere', { composeDir: machine.folder('other') }, [8080]),
      container('ddd', 'app-old-1', { composeDir: worktree }, [], false),
    ]);

    const servers = await waitFor(main.api, 'servers', (list) => list.length > 0, { sessionId: worktreeSession });

    expect(servers).toEqual([
      { kind: 'container', key: `container:${'aaa'.padEnd(64, '0')}`, id: 'aaa'.padEnd(64, '0'), name: 'app-web-1', service: 'web', image: 'app-web-1:latest', ports: [3000, 3001], startedAt: Date.parse('2026-12-01T09:00:00.123Z') },
      { kind: 'container', key: `container:${'bbb'.padEnd(64, '0')}`, id: 'bbb'.padEnd(64, '0'), name: 'scratch', image: 'scratch:latest', ports: [], startedAt: Date.parse('2026-12-01T09:00:00.123Z') },
    ]);
  });

  it.skipIf(windows)('are the processes listening on a port from its working copy', async () => {
    const machine = tempMachine();
    const { main, worktree, worktreeSession } = await withSessions(machine);
    const devServer = await listenIn(worktree);
    await listenIn(machine.folder('other'));

    const servers = await waitFor(main.api, 'servers', (list) => list.length > 0, { sessionId: worktreeSession });

    expect(servers).toEqual([{ kind: 'local', key: `local:${devServer.pid}`, name: 'node', pid: devServer.pid, command: expect.stringContaining('createServer'), ports: [devServer.port], startedAt: expect.any(Number) }]);
  });

  it("of a checkout Session leave out those of a worktree Session's inside the checkout", async () => {
    const machine = tempMachine();
    const { main, checkout, checkoutSession } = await withSessions(machine);
    await main.api.invoke('settings.set', { worktreeRoot: `${checkout}/.worktrees` });
    const sessions = await waitFor(main.api, 'sessions', () => true);
    const project = sessions[0]!.projectId;
    const nested = await main.api.invoke('sessions.create', { projectId: project, workingCopy: 'worktree', prompt: 'Nested' });
    machine.installDocker([container('aaa', 'checkout-db', { composeDir: checkout }), container('bbb', 'nested-db', { composeDir: nested.workingCopy.path })]);

    expect(keys(await waitFor(main.api, 'servers', (list) => list.length > 0, { sessionId: checkoutSession }))).toEqual([`container:${'aaa'.padEnd(64, '0')}`]);
    expect(keys(await waitFor(main.api, 'servers', (list) => list.length > 0, { sessionId: nested.id }))).toEqual([`container:${'bbb'.padEnd(64, '0')}`]);
  });

  it('show up on the next look while the window has the focus', async () => {
    const machine = tempMachine();
    const { main, worktree, worktreeSession } = await withSessions(machine);
    machine.installDocker([]);
    const seen: Server[][] = [];
    main.api.subscribe('servers', (list) => seen.push(list), { sessionId: worktreeSession });
    await until(() => machine.dockerInvocations().length >= 1);
    machine.installDocker([container('aaa', 'app-web-1', { composeDir: worktree })]);

    await main.elapse(10_000);
    expect(seen.at(-1)).toEqual([]);

    main.setWindowFocused(true);
    await main.elapse(10_000);
    expect(keys(await waitFor(main.api, 'servers', (list) => list.length > 0, { sessionId: worktreeSession }))).toEqual([`container:${'aaa'.padEnd(64, '0')}`]);
  });

  it('keep the containers still there when one goes between listing and inspecting', async () => {
    const machine = tempMachine();
    const { main, worktree, worktreeSession } = await withSessions(machine);
    machine.installDocker([{ ...container('aaa', 'app-job-1', { composeDir: worktree }), GoneBeforeInspect: true }, container('bbb', 'app-web-1', { composeDir: worktree })]);

    expect(keys(await waitFor(main.api, 'servers', (list) => list.length > 0, { sessionId: worktreeSession }))).toEqual([`container:${'bbb'.padEnd(64, '0')}`]);
  });

  it.skipIf(windows)('leave containers out while Docker is missing or its daemon is down', async () => {
    const machine = tempMachine();
    const { main, worktree, worktreeSession } = await withSessions(machine);
    machine.installDocker([container('aaa', 'app-web-1', { composeDir: worktree })], { daemonDown: true });
    const devServer = await listenIn(worktree);

    expect(keys(await waitFor(main.api, 'servers', (list) => list.length > 0, { sessionId: worktreeSession }))).toEqual([`local:${devServer.pid}`]);
  });

  it.skipIf(windows)('can be stopped: containers with docker stop, a process with what it started', async () => {
    const machine = tempMachine();
    const { main, worktree, worktreeSession } = await withSessions(machine);
    machine.installDocker([container('aaa', 'app-web-1', { composeDir: worktree }), container('bbb', 'app-db-1', { composeDir: worktree })]);
    const devServer = await listenIn(worktree);
    await waitFor(main.api, 'servers', (list) => list.length === 3, { sessionId: worktreeSession });

    await main.api.invoke('sessions.stopServers', { id: worktreeSession, keys: [`container:${'aaa'.padEnd(64, '0')}`, `local:${devServer.pid}`] });

    expect(machine.dockerInvocations()).toContainEqual(['stop', 'aaa'.padEnd(64, '0')]);
    await processEnded(devServer.pid);
    expect(keys(await waitFor(main.api, 'servers', (list) => list.length === 1, { sessionId: worktreeSession }))).toEqual([`container:${'bbb'.padEnd(64, '0')}`]);
  });

  it.skipIf(windows)('stop the others when one has ended meanwhile', async () => {
    const machine = tempMachine();
    const { main, worktree, worktreeSession } = await withSessions(machine);
    machine.installDocker([container('aaa', 'app-web-1', { composeDir: worktree })]);
    const devServer = await listenIn(worktree);
    await waitFor(main.api, 'servers', (list) => list.length === 2, { sessionId: worktreeSession });
    process.kill(devServer.pid, 'SIGKILL');
    await processEnded(devServer.pid);

    await main.api.invoke('sessions.stopServers', { id: worktreeSession, keys: [`local:${devServer.pid}`, `container:${'aaa'.padEnd(64, '0')}`] });

    expect(machine.dockerStops()).toEqual([{ id: 'aaa'.padEnd(64, '0'), workingDirThere: true }]);
  });

  it.skipIf(windows)("won't stop a process listening outside its working copy", async () => {
    const machine = tempMachine();
    const { main, worktreeSession } = await withSessions(machine);
    const other = await listenIn(machine.folder('other'));

    await expect(main.api.invoke('sessions.stopServers', { id: worktreeSession, keys: [`local:${other.pid}`] })).rejects.toThrow("isn't one of this Session's servers");
    expect(() => process.kill(other.pid, 0)).not.toThrow();
  });

  it("won't stop a container that isn't one of the Session's Servers", async () => {
    const machine = tempMachine();
    const { main, worktreeSession } = await withSessions(machine);
    machine.installDocker([container('ccc', 'elsewhere', { composeDir: machine.folder('other') })]);

    await expect(main.api.invoke('sessions.stopServers', { id: worktreeSession, keys: [`container:${'ccc'.padEnd(64, '0')}`] })).rejects.toThrow("isn't one of this Session's servers");
    expect(machine.dockerInvocations().some(([command]) => command === 'stop')).toBe(false);
  });

  it('are offered for stopping on Archive or Delete only when the worktree goes with the Session', async () => {
    const machine = tempMachine();
    const { main, checkout, worktree, worktreeSession, checkoutSession } = await withSessions(machine);
    machine.installDocker([container('aaa', 'app-web-1', { composeDir: worktree }), container('bbb', 'checkout-db', { composeDir: checkout })]);

    expect(keys(await main.api.invoke('sessions.worktreeServers', { id: worktreeSession }))).toEqual([`container:${'aaa'.padEnd(64, '0')}`]);
    expect(await main.api.invoke('sessions.worktreeServers', { id: checkoutSession })).toEqual([]);
  });

  it('are stopped with the Session archived, when asked', async () => {
    const machine = tempMachine();
    const { main, worktree, worktreeSession } = await withSessions(machine);
    machine.installDocker([container('aaa', 'app-web-1', { composeDir: worktree })]);

    expect(await main.api.invoke('sessions.archive', { id: worktreeSession, stopServers: true })).toEqual({ archived: true });

    expect(machine.dockerStops()).toEqual([{ id: 'aaa'.padEnd(64, '0'), workingDirThere: true }]);
    expect(existsSync(worktree)).toBe(false);
  });

  it('are left running when the Session is archived without asking', async () => {
    const machine = tempMachine();
    const { main, worktree, worktreeSession } = await withSessions(machine);
    machine.installDocker([container('aaa', 'app-web-1', { composeDir: worktree })]);

    expect(await main.api.invoke('sessions.archive', { id: worktreeSession })).toEqual({ archived: true });

    expect(machine.dockerInvocations().some(([command]) => command === 'stop')).toBe(false);
  });

  it('are stopped with the Session deleted, when asked', async () => {
    const machine = tempMachine();
    const { main, worktree, worktreeSession } = await withSessions(machine);
    machine.installDocker([container('aaa', 'app-web-1', { composeDir: worktree })]);

    expect(await main.api.invoke('sessions.delete', { id: worktreeSession, stopServers: true })).toEqual({ deleted: true });

    expect(machine.dockerStops()).toEqual([{ id: 'aaa'.padEnd(64, '0'), workingDirThere: true }]);
  });
});
