import { expect, it, vi } from 'vitest';
import type { ProjectClone } from '../../src/shared/clones';
import { wslEnvironmentId } from '../../src/shared/environment-ids';
import { ProjectClones } from '../../src/main/projects/project-clones';
import { ManualClock, until } from './harness';

const id = '123e4567-e89b-42d3-a456-426614174000';
const project = { name: 'App', color: 'blue', branchPrefix: 'loom' } as const;

function clonesIn(answer: (method: string) => unknown, { projectsRoot = '~/loom/projects', home = '/home/loic' } = {}) {
  const asked: { method: string; params: unknown }[] = [];
  const link = vi.fn();
  const request = async (method: string, _timeout: number, params: unknown) => {
    asked.push({ method, params });
    return await answer(method);
  };
  const clones = new ProjectClones({
    clock: new ManualClock(),
    environment: () => ({ label: 'Ubuntu', home: () => home, ready: async () => {}, request: request as never }),
    projectsRoot: () => projectsRoot,
    link,
  });
  return { clones, asked, link };
}

it('puts a clone on a Windows drive where a WSL Environment sees it', async () => {
  const { clones } = clonesIn(() => ({ inUse: false }), { projectsRoot: 'D:\\code\\' });
  const environmentId = wslEnvironmentId('Ubuntu');
  const url = 'https://github.com/acme/app.git';
  expect(await clones.folder({ environmentId, url })).toEqual({ path: '/mnt/d/code/app', inUse: false });
  expect(await clones.folder({ environmentId, url, path: '\\\\wsl.localhost\\Ubuntu\\srv\\app' })).toEqual({ path: '/srv/app', inUse: false });
  expect(await clones.folder({ environmentId, url, path: '~/app' })).toEqual({ path: '/home/loic/app', inUse: false });
});

it('suggests a folder of Windows with its own slashes', async () => {
  const { clones } = clonesIn(() => ({ inUse: false }), { home: 'C:\\Users\\loic' });
  expect(await clones.folder({ environmentId: 'native', url: 'https://github.com/acme/app.git' })).toEqual({ path: 'C:\\Users\\loic\\loom\\projects\\app', inUse: false });
  expect(await clones.folder({ environmentId: 'native', url: 'https://github.com/acme/app.git', path: 'D:\\code/app' })).toEqual({ path: 'D:\\code\\app', inUse: false });
});

it('removes a clone cancelled while it goes to its place', async () => {
  let placed!: () => void;
  const { clones, asked, link } = clonesIn((method) => {
    if (method === 'clone.check') return { inUse: false };
    if (method === 'clone.run') return { exitCode: 0, stderr: '' };
    return method === 'clone.place' ? new Promise<void>((resolve) => (placed = resolve)) : {};
  });
  await clones.start({ id, environmentId: 'native', url: 'https://github.com/acme/app.git', path: '/srv/app', project, awaitsFiles: false });
  let state: ProjectClone | undefined;
  clones.subscribe({ id }, (clone) => (state = clone));
  await until(() => asked.some(({ method }) => method === 'clone.place'));
  const cancelled = clones.cancel({ id });
  placed();
  await cancelled;
  expect(state).toEqual({ state: 'gone' });
  expect(link).not.toHaveBeenCalled();
  expect(asked).toContainEqual({ method: 'files.remove', params: { path: '/srv/app' } });
});
