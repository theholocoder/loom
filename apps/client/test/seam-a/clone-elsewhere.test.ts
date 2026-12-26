import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { nameOnMachine, idOnMachine } from '../../src/shared/machine-ids';
import type { CloneElsewhere, CloneElsewhereParams } from '../../src/shared/clones';
import { git, tempDir, tempMachine, until, waitFor, waitingOn } from './harness';
import { now, said } from './looms-at-work';
import { link, loom, type RunningLoom } from './two-looms';

const look = { name: 'App', color: 'yellow', branchPrefix: 'loom/' } as const;
const onWindows = process.platform === 'win32';
const session = { workingCopy: 'checkout', prompt: 'Fix the login' } as const;
const only = (state: CloneElsewhere['state']) => (list: CloneElsewhere[]) => list.length === 1 && list[0]!.state === state;

function put(folder: string, path: string, content: string, mode?: number): void {
  mkdirSync(dirname(join(folder, path)), { recursive: true });
  writeFileSync(join(folder, path), content);
  if (mode !== undefined) chmodSync(join(folder, path), mode);
}

async function apart() {
  const [near, far] = [tempMachine(), tempMachine()];
  const origin = near.gitOrigin('app');
  const checkout = near.gitClone(origin, 'app');
  const other = far.gitClone(origin, 'app-of-the-workstation');
  const ssh = { near: near.serveOverSsh(dirname(origin)), far: far.serveOverSsh(dirname(origin)) };
  const url = ssh.far.url('app.git');
  for (const repo of [checkout, other]) {
    git(repo, 'remote', 'set-url', 'origin', url);
    put(repo, '.git/info/exclude', '.env\n.env.*\n*.pem\nnode_modules/\nlocal/\n');
  }
  const laptop = await loom('laptop', { machine: near, checkout, turns: [{ chunks: ['Done here'] }] });
  const workstation = await loom('workstation', { machine: far, checkout: other, turns: [{ chunks: ['Done there'] }], userDataDir: tempDir('loom-workstation-') });
  const { number, cable, port } = await link(laptop, workstation);
  const there = nameOnMachine(number, 'native');
  const folder = join(far.home, 'loom', 'projects', 'app');
  const shown = () => laptop.api.invoke('projects.cloneSource', { id: laptop.project.id }).then(
    (source) => source.url,
    () => url,
  );
  const start = async (params: Partial<CloneElsewhereParams> = {}) => laptop.api.invoke('clones.start', { projectId: laptop.project.id, environmentId: there, url: await shown(), path: folder, files: [], session, ...params });
  return { laptop, workstation, ssh, origin, url, number, there, folder, cable, port, start };
}

const projectsOf = async ({ ownApi }: RunningLoom) => (await ownApi.invoke('projects.list')).length;

function stagedFiles(folder: string): string[] {
  return (existsSync(dirname(folder)) ? readdirSync(dirname(folder)) : [])
    .filter((name) => name.startsWith('.loom-clone-'))
    .flatMap((name) => {
      const clone = join(dirname(folder), name, 'r');
      return existsSync(clone) ? readdirSync(clone).map((file) => join(clone, file)) : [];
    });
}

function nothingLeftBeside(folder: string): void {
  expect(existsSync(folder)).toBe(false);
  expect(existsSync(dirname(folder)) ? readdirSync(dirname(folder)) : []).toEqual([]);
}

describe('a Project missing on a linked machine', () => {
  it('is cloned there with its look, and its first prompt starts on its own', async () => {
    const { laptop, workstation, url, number, there, folder, start } = await apart();
    const { api, project } = laptop;
    await api.invoke('projects.edit', { id: project.id, name: 'The app', color: 'yellow' });
    await api.invoke('projects.setBranchPrefix', { id: project.id, branchPrefix: 'loic' });
    expect(await api.invoke('projects.cloneSource', { id: project.id })).toEqual({ url });
    expect(await api.invoke('projects.cloneFolder', { environmentId: there, url })).toEqual({ path: folder, inUse: false });

    await start();
    const [done] = await waitFor(api, 'clones', only('started'));
    const id = (done as { sessionId: number }).sessionId;
    await waitFor(api, 'transcript', said('Done there'), { sessionId: id });
    await waitFor(api, 'sessions', waitingOn(id, 'finished'));

    const cloned = (await workstation.ownApi.invoke('projects.list')).find(({ checkout }) => checkout.path === folder.replaceAll('\\', '/'))!;
    expect(cloned).toMatchObject({ name: 'The app', color: 'yellow', branchPrefix: 'loic' });
    expect(now(api, 'sessions').find((s) => s.id === id)!.projectId).toBe(idOnMachine(number, cloned.id));
    expect(git(folder, 'remote', 'get-url', 'origin')).toBe(url);
    expect(readFileSync(join(folder, 'README.md'), 'utf8')).toBe('# app\n');
    expect(readdirSync(dirname(folder))).toEqual(['app']);
    await api.invoke('clones.dismiss', { id: done!.id });
    expect(now(api, 'clones')).toEqual([]);
  });

  it('takes the ignored files the user ticked, and only them', async () => {
    const { laptop, workstation, folder, start } = await apart();
    const { api, project, checkout } = laptop;
    const long = 'KEY=value\n'.repeat(300_000);
    put(checkout, '.env', long, 0o600);
    put(checkout, '.env.local', 'LOCAL=1\n', 0o644);
    put(checkout, 'server.pem', 'not asked for\n', 0o600);
    put(checkout, 'local/a/run.sh', '#!/bin/sh\n', 0o755);
    put(checkout, 'local/empty', '');
    put(checkout, 'node_modules/left/index.js', 'x');
    const { entries } = await api.invoke('projects.ignoredFiles', { id: project.id });
    expect(entries.map(({ path, folder }) => [path, folder === true]).sort()).toEqual([['.env', false], ['.env.local', false], ['local', true], ['node_modules', true], ['server.pem', false]]);

    await start({ files: [{ path: '.env' }, { path: '.env.local' }, { path: 'local', folder: true }] });
    await waitFor(api, 'clones', only('started'));

    expect(readFileSync(join(folder, '.env'), 'utf8') === long).toBe(true);
    expect(readFileSync(join(folder, 'local/empty'), 'utf8')).toBe('');
    expect(existsSync(join(folder, 'server.pem'))).toBe(false);
    expect(existsSync(join(folder, 'node_modules'))).toBe(false);
    if (!onWindows) {
      for (const path of ['.env', '.env.local']) expect(statSync(join(folder, path)).mode & 0o077).toBe(0);
      expect(statSync(join(folder, 'local/a/run.sh')).mode & 0o100).toBe(0o100);
    }
    expect(git(folder, 'status', '--porcelain')).toBe('');
    expect(await projectsOf(workstation)).toBe(2);
  });

  it('is brought from the linked machine to this one the same way', async () => {
    const { laptop, workstation, number, start } = await apart();
    put(workstation.checkout, '.env', 'FROM=there\n', 0o600);
    const folder = join(laptop.machine.home, 'loom', 'projects', 'app').replaceAll('\\', '/');

    await start({ projectId: idOnMachine(number, workstation.project.id), environmentId: 'native', path: '~/loom/projects/app', files: [{ path: '.env' }] });
    await waitFor(laptop.api, 'clones', only('started'));

    expect(readFileSync(join(folder, '.env'), 'utf8')).toBe('FROM=there\n');
    expect(await projectsOf(laptop)).toBe(2);
  });

  it("shows git's own error, keeps the first prompt, and starts it when tried again", async () => {
    const { laptop, workstation, origin, folder, start } = await apart();
    const { api } = laptop;
    renameSync(origin, `${origin}-away`);

    await start();
    const [failed] = await waitFor(api, 'clones', only('failed'));
    expect((failed as { error: string }).error).toMatch(/app\.git.*does not appear to be a git repository/s);
    nothingLeftBeside(folder);
    expect(await projectsOf(workstation)).toBe(1);

    renameSync(`${origin}-away`, origin);
    await api.invoke('clones.retry', { id: failed!.id });
    const [done] = await waitFor(api, 'clones', only('started'));
    const said = await waitFor(api, 'transcript', (list) => list.some((i) => i.kind === 'user'), { sessionId: (done as { sessionId: number }).sessionId });
    expect(said.filter((i) => i.kind === 'user').map(({ text }) => text)).toEqual(['Fix the login']);
  });

  it('leaves nothing behind once cancelled', async () => {
    const { laptop, workstation, ssh, folder, start } = await apart();
    ssh.far.hold();
    const { id } = await start();
    await until(() => ssh.far.connections().length > 0);
    await laptop.api.invoke('clones.dismiss', { id });
    expect(now(laptop.api, 'clones')).toEqual([]);
    await until(() => !existsSync(join(workstation.machine.home, 'loom')));
    ssh.far.release();
    nothingLeftBeside(folder);
    expect(await projectsOf(workstation)).toBe(1);
  });

  it('goes on there while the connection is down, and its Session starts once it is back', async () => {
    const { laptop, workstation, ssh, folder, cable, port, start } = await apart();
    ssh.far.hold();
    await start();
    await until(() => ssh.far.connections().length > 0);
    cable.leadTo(1);
    cable.cut();
    await waitFor(laptop.api, 'clones', ([clone]) => clone?.reconnecting === 'workstation');
    ssh.far.release();
    await waitFor(workstation.ownApi, 'projects', (list) => list.length === 2);
    expect(existsSync(folder)).toBe(true);
    expect(now(laptop.api, 'clones')[0]!.state).toBe('cloning');

    cable.leadTo(port);
    laptop.clock.advance(30_000);
    await waitFor(laptop.api, 'clones', only('started'));
    expect(ssh.far.connections()).toHaveLength(1);
  });

  it('says so when Loom restarts there before it is finished, and clones again when tried again', async () => {
    const { laptop, workstation, ssh, folder, port, start } = await apart();
    ssh.far.hold();
    await start();
    await until(() => ssh.far.connections().length > 0);
    const { machine, userDataDir, checkout } = workstation;
    await workstation.close();
    ssh.far.release();
    await waitFor(laptop.api, 'clones', ([clone]) => clone?.reconnecting === 'workstation');
    await until(() => !existsSync(join(machine.home, 'loom')));
    await loom('workstation', { machine, checkout, userDataDir, port });
    laptop.clock.advance(30_000);
    const [failed] = await waitFor(laptop.api, 'clones', only('failed'));
    expect((failed as { error: string }).error).toBe('Loom restarted on workstation before the clone was finished.');
    nothingLeftBeside(folder);
    await laptop.api.invoke('clones.retry', { id: failed!.id });
    await waitFor(laptop.api, 'clones', only('started'));
  });

  it('goes on with a clone that finished before Loom restarted there', async () => {
    const { laptop, workstation, ssh, cable, port, start } = await apart();
    if (!onWindows) {
      mkdirSync(join(workstation.machine.home, 'loom'));
      symlinkSync(tempDir('loom-other-disk-'), join(workstation.machine.home, 'loom', 'projects'));
    }
    ssh.far.hold();
    await start();
    await until(() => ssh.far.connections().length > 0);
    cable.leadTo(1);
    cable.cut();
    await waitFor(laptop.api, 'clones', ([clone]) => clone?.reconnecting === 'workstation');
    ssh.far.release();
    await waitFor(workstation.ownApi, 'projects', (list) => list.length === 2);
    const { machine, userDataDir, checkout } = workstation;
    await workstation.close();
    const back = await loom('workstation', { machine, checkout, userDataDir, port });
    cable.leadTo(port);
    laptop.clock.advance(30_000);
    await waitFor(laptop.api, 'clones', only('started'));
    expect(ssh.far.connections()).toHaveLength(1);
    expect(await projectsOf(back)).toBe(2);
  });

  it('is not cloned twice when only its Session could not start', async () => {
    const { laptop, workstation, ssh, start } = await apart();
    const path = join(tempDir('loom-attached-'), 'notes.md');
    writeFileSync(path, 'Look here');
    ssh.far.hold();
    await start({ session: { ...session, attachments: [{ name: 'notes.md', path }] } });
    await until(() => ssh.far.connections().length > 0);
    rmSync(path);
    ssh.far.release();
    const [failed] = await waitFor(laptop.api, 'clones', only('failed'));
    expect(failed).toMatchObject({ clonedAs: expect.any(Number) });
    writeFileSync(path, 'Look here');
    await laptop.api.invoke('clones.retry', { id: failed!.id });
    await waitFor(laptop.api, 'clones', only('started'));
    expect(ssh.far.connections()).toHaveLength(1);
    expect(await projectsOf(workstation)).toBe(2);
  });

  it('sends a file again from its start after a drop halfway', async () => {
    const { laptop, folder, cable, port, start } = await apart();
    const long = Buffer.alloc(16 * 1024 * 1024, 'KEY=value');
    writeFileSync(join(laptop.checkout, '.env'), long);
    await start({ files: [{ path: '.env' }] });
    await waitFor(laptop.api, 'clones', only('copying'));
    await until(() => stagedFiles(folder).some((path) => path.endsWith('.env') && statSync(path).size > 0));
    cable.leadTo(1);
    cable.cut();
    const [cut] = await waitFor(laptop.api, 'clones', ([clone]) => clone?.reconnecting === 'workstation');
    expect(cut).toMatchObject({ state: 'copying', copied: 0, total: 1 });
    cable.leadTo(port);
    laptop.clock.advance(30_000);
    await waitFor(laptop.api, 'clones', only('started'));
    expect(readFileSync(join(folder, '.env')).equals(long)).toBe(true);
  });

  it('sends its files after a drop before they left', async () => {
    const { laptop, ssh, folder, cable, port, start } = await apart();
    put(laptop.checkout, '.env', 'A=1\n');
    ssh.far.hold();
    await start({ files: [{ path: '.env' }] });
    await until(() => ssh.far.connections().length > 0);
    cable.leadTo(1);
    cable.cut();
    await waitFor(laptop.api, 'clones', ([clone]) => clone?.reconnecting === 'workstation');
    ssh.far.release();
    cable.leadTo(port);
    laptop.clock.advance(30_000);
    await waitFor(laptop.api, 'clones', only('started'));
    expect(readFileSync(join(folder, '.env'), 'utf8')).toBe('A=1\n');
  });

  it('is dropped there when its files never come', async () => {
    const { laptop, workstation, ssh, folder, cable, start } = await apart();
    put(laptop.checkout, '.env', 'A=1\n');
    ssh.far.hold();
    await start({ files: [{ path: '.env' }] });
    await until(() => ssh.far.connections().length > 0);
    cable.leadTo(1);
    cable.cut();
    await waitFor(laptop.api, 'clones', ([clone]) => clone?.reconnecting === 'workstation');
    ssh.far.release();
    await until(() => stagedFiles(folder).some((path) => path.endsWith('README.md')));
    for (let day = 0; day < 2; day++) await workstation.elapse(24 * 60 * 60_000);
    await until(() => !existsSync(join(workstation.machine.home, 'loom')));
  });

  it('never goes into a folder that already has files', async () => {
    const { laptop, workstation, there, url, folder, start } = await apart();
    put(folder, 'notes.txt', 'mine');
    expect(await laptop.api.invoke('projects.cloneFolder', { environmentId: there, url, path: '~/loom/projects/app' })).toEqual({ path: folder, inUse: true });
    await start();
    const [failed] = await waitFor(laptop.api, 'clones', only('failed'));
    expect((failed as { error: string }).error).toBe(`${folder} already exists and isn't an empty folder. Pick another folder.`);
    expect(readdirSync(folder)).toEqual(['notes.txt']);

    rmSync(folder, { recursive: true });
    await laptop.api.invoke('clones.retry', { id: failed!.id });
    await waitFor(laptop.api, 'clones', only('started'));
    expect(await projectsOf(workstation)).toBe(2);
  });

  it('never sends or shows the credentials of its origin', async () => {
    const { laptop, workstation, start } = await apart();
    git(laptop.checkout, 'remote', 'set-url', 'origin', 'https://someone:hunter2@127.0.0.1:1/acme/app.git');
    expect(await laptop.api.invoke('projects.cloneSource', { id: laptop.project.id })).toEqual({ url: 'https://127.0.0.1:1/acme/app.git' });
    await start();
    const [failed] = await waitFor(laptop.api, 'clones', only('failed'));
    expect((failed as { error: string }).error).toContain('127.0.0.1');
    expect(JSON.stringify(failed)).not.toMatch(/hunter2|someone/);

    const id = '123e4567-e89b-42d3-a456-426614174000';
    await workstation.ownApi.invoke('projects.clone', { id, environmentId: 'native', url: 'https://someone:hunter2@127.0.0.1:1/acme/app.git', path: '~/x', awaitsFiles: false, project: look });
    const refused = await waitFor(workstation.ownApi, 'projectClone', (clone) => clone.state === 'failed', { id });
    expect(JSON.stringify(refused)).not.toMatch(/hunter2|someone/);
  });

  it('keeps the credentials of its origin out of the Projects the other machine sees', async () => {
    const { laptop, workstation, number } = await apart();
    git(workstation.checkout, 'remote', 'set-url', 'origin', 'https://someone:hunter2@127.0.0.1:1/acme/other.git');
    await workstation.ownApi.invoke('projects.check');
    const seen = await waitFor(laptop.api, 'projects', (list) => list.some(({ id, forge }) => id > idOnMachine(number, 0) && forge.remote?.includes('other')));
    expect(JSON.stringify(seen)).not.toMatch(/hunter2|someone/);
  });

  it('fails alone when a machine sends more of a file than asked, and the agents here go on', async () => {
    const { laptop, start, workstation } = await apart();
    put(laptop.checkout, '.env', 'KEY=value');
    await start();
    await waitFor(laptop.api, 'clones', only('started'));
    const id = '123e4567-e89b-42d3-a456-426614174000';
    const { url } = await laptop.api.invoke('projects.cloneSource', { id: laptop.project.id });
    await workstation.ownApi.invoke('projects.clone', { id, environmentId: 'native', url, path: '~/again', awaitsFiles: true, project: look });
    await waitFor(workstation.ownApi, 'projectClone', (clone) => clone.state === 'awaiting-files', { id });
    await expect(workstation.ownApi.invoke('projects.writeClonedFile', { id, path: '.env', offset: 0, data: new Uint8Array(13 * 1024 * 1024) })).rejects.toThrow('too large');
    await expect(workstation.ownApi.invoke('projects.writeClonedFile', { id, path: '.env', offset: 0, data: new Uint8Array(3) })).resolves.toEqual({ written: true });
    expect((await workstation.ownApi.invoke('environments.list'))[0]).toMatchObject({ state: 'connected' });
  });

  it('is refused by the owning Loom when its address is not one of a server', async () => {
    const { workstation } = await apart();
    const clone = { id: '123e4567-e89b-42d3-a456-426614174000', environmentId: 'native', path: '~/x', awaitsFiles: false, project: look };
    for (const url of [`file://${workstation.checkout}`, workstation.checkout, 'ext::sh -c id', '--upload-pack=id'])
      await expect(workstation.ownApi.invoke('projects.clone', { ...clone, url })).rejects.toThrow('Loom clones over https or ssh only.');
    await expect(workstation.ownApi.invoke('projects.clone', { ...clone, url: 'https://127.0.0.1:1/app', path: 'x' })).rejects.toThrow('it must be an absolute path');
  });

  it('writes no file outside the clone, nor over a file of the repository', async () => {
    const { workstation, url, folder } = await apart();
    const { ownApi, machine } = workstation;
    const id = '123e4567-e89b-42d3-a456-426614174000';
    await ownApi.invoke('projects.clone', { id, environmentId: 'native', url, path: folder, awaitsFiles: true, project: look });
    await waitFor(ownApi, 'projectClone', (clone) => clone.state === 'awaiting-files', { id });
    const write = (path: string) => ownApi.invoke('projects.writeClonedFile', { id, path, offset: 0, data: Buffer.from('owned') });
    for (const path of ['../../escaped', '/tmp/loom-escaped', '.git/hooks/post-checkout', '.GIT/config', 'a/../../escaped', '.']) await expect(write(path)).rejects.toThrow('Loom refuses the path');
    if (!onWindows) {
      const staged = readdirSync(dirname(folder)).find((name) => name.startsWith('.loom-clone-'))!;
      symlinkSync(machine.home, join(dirname(folder), staged, 'r', 'out'));
      await expect(write('out/escaped')).rejects.toThrow('it leads elsewhere');
      expect(existsSync(join(machine.home, 'escaped'))).toBe(false);
    }
    expect(await write('README.md')).toEqual({ written: false });
    expect(await write('.env')).toEqual({ written: true });
    await ownApi.invoke('projects.finishClone', { id });
    expect(readFileSync(join(folder, 'README.md'), 'utf8')).toBe('# app\n');
    expect(readFileSync(join(folder, '.env'), 'utf8')).toBe('owned');
    await expect(write('.env')).rejects.toThrow("This clone isn't waiting for files.");
  });

  it('only gives away files git ignores', async () => {
    const { laptop } = await apart();
    const { api, project, checkout } = laptop;
    put(checkout, 'draft.txt', 'untracked');
    for (const path of ['README.md', 'draft.txt', '../app.git/HEAD', '.git/config', 'absent']) await expect(api.invoke('projects.readIgnoredFile', { id: project.id, path, offset: 0 })).rejects.toThrow();
  });
});
