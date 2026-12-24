import type { Commands, Project } from '../../shared/api';
import { branchPrefixError } from '../../shared/branches';
import { cloneUrl, folderInUse, repositoryNameOf, type ClonedProject, type CloneFolder, type CloneProgress, type ProjectClone } from '../../shared/clones';
import { pathInEnvironment } from '../../shared/environment-paths';
import { UserError } from '../../shared/errors';
import { isProjectColor, projectNameError } from '../../shared/projects';
import { checkRootedPath } from '../../shared/settings';
import type { Clock, TimerHandle } from '../clock';
import { BridgeRequestError } from '../environments/bridge-connection';
import type { BridgeCall, ExecResult } from '../environments/exec';
import { commandFailure } from '../environments/failures';
import { expandHome } from '../environments/folders';
import { Topic } from '../topic';

const CLONE_TIMEOUT_MS = 24 * 60 * 60_000;
const FILES_AWAITED_MS = 24 * 60 * 60_000;
const REQUEST_TIMEOUT_MS = 60_000;
const REMOVE_TIMEOUT_MS = 10 * 60_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface CloneEnvironment {
  label: string;
  home(): string | undefined;
  ready(): Promise<void>;
  request: BridgeCall;
}

interface ProjectClonesOptions {
  clock: Clock;
  environment(id: string): CloneEnvironment;
  projectsRoot(): string;
  link(place: { environmentId: string; path: string }, given: ClonedProject): Promise<Project>;
}

interface Clone {
  environment: CloneEnvironment;
  params: Commands['projects.clone']['params'];
  path: string;
  status: Topic<ProjectClone>;
  cancelled: boolean;
  placing?: Promise<void>;
  waiting?: TimerHandle;
}

const RESTARTED = 'Loom restarted there before the clone was finished.';

const GONE = new Topic<ProjectClone>({ state: 'gone' });

export class ProjectClones {
  private readonly clones = new Map<string, Clone>();

  constructor(private readonly options: ProjectClonesOptions) {}

  async folder({ environmentId, url, path }: Commands['projects.cloneFolder']['params']): Promise<CloneFolder> {
    const environment = this.options.environment(environmentId);
    await environment.ready();
    const typed = path ?? `${this.options.projectsRoot().replace(/[/\\]+$/, '')}/${repositoryNameOf(cloneUrl(url))}`;
    const folder = folderIn(environment, pathInEnvironment(environmentId, typed));
    return { path: folder, ...(await environment.request<{ inUse: boolean }>('clone.check', REQUEST_TIMEOUT_MS, { path: folder })) };
  }

  async start(params: Commands['projects.clone']['params']): Promise<void> {
    if (!UUID.test(params.id)) throw new Error('a clone needs an id of its own');
    if (this.clones.has(params.id)) return;
    checkGiven(params.project);
    const url = cloneUrl(params.url);
    const { path, inUse } = await this.folder(params);
    if (inUse) throw new UserError(folderInUse(path));
    if (this.clones.has(params.id)) return;
    const clone: Clone = { environment: this.options.environment(params.environmentId), params: { ...params, url }, path, status: new Topic<ProjectClone>({ state: 'cloning', phase: 'preparing' }), cancelled: false };
    this.clones.set(params.id, clone);
    void this.run(clone);
  }

  progressed({ clone: id, ...progress }: CloneProgress & { clone: string }): void {
    const status = this.clones.get(id)?.status;
    if (status?.value.state === 'cloning') status.set({ state: 'cloning', ...progress });
  }

  subscribe({ id }: { id: string }, listener: (clone: ProjectClone) => void): () => void {
    return (this.clones.get(id)?.status ?? GONE).subscribe(listener);
  }

  async writeFile({ id, path, offset, data, executable }: Commands['projects.writeClonedFile']['params']): Promise<{ written: boolean }> {
    const clone = this.clones.get(id);
    if (!clone) throw new UserError(RESTARTED);
    if (clone.status.value.state !== 'awaiting-files' || clone.placing) throw new UserError("This clone isn't waiting for files.");
    if (!(data instanceof Uint8Array)) throw new Error('a file to copy needs its bytes');
    this.awaitFiles(clone);
    return clone.environment.request<{ written: boolean }>('clone.writeFile', REQUEST_TIMEOUT_MS, { clone: id, path, offset, data: Buffer.from(data).toString('base64'), executable: executable === true }).catch((error: unknown) => {
      throw isUnknownClone(error) ? new UserError(RESTARTED) : error;
    });
  }

  async finish({ id }: { id: string }): Promise<void> {
    const clone = this.clones.get(id);
    if (clone?.status.value.state !== 'awaiting-files') return;
    this.stopWaiting(clone);
    await (clone.placing ??= this.place(clone).catch((error: unknown) => this.fail(clone, error)));
  }

  async cancel({ id }: { id: string }): Promise<void> {
    const clone = this.clones.get(id);
    if (!clone || clone.status.value.state === 'done') return;
    clone.cancelled = true;
    this.stopWaiting(clone);
    await clone.placing?.catch(() => {});
    if (this.clones.get(id) !== clone || (clone.status.value.state as ProjectClone['state']) === 'done') return;
    await this.discard(clone);
    this.clones.delete(id);
    clone.status.set({ state: 'gone' });
  }

  close(): void {
    for (const clone of this.clones.values()) this.stopWaiting(clone);
  }

  private async run(clone: Clone): Promise<void> {
    const { environment, params, path } = clone;
    try {
      const result = await environment.request<Pick<ExecResult, 'exitCode' | 'stderr'>>('clone.run', CLONE_TIMEOUT_MS, { clone: params.id, url: params.url, path });
      if (result.exitCode !== 0) throw commandFailure(`Couldn't clone ${repositoryNameOf(params.url)}`, 'git', { ...result, path: 'git', stdout: '' });
      if (clone.cancelled) return await this.discard(clone);
      if (!params.awaitsFiles) return await (clone.placing = this.place(clone));
      clone.status.set({ state: 'awaiting-files' });
      this.awaitFiles(clone);
    } catch (error) {
      await this.fail(clone, error);
    }
  }

  private async place(clone: Clone): Promise<void> {
    const { environment, params, path, status } = clone;
    await environment.request('clone.place', REQUEST_TIMEOUT_MS, { clone: params.id });
    let project: Project;
    try {
      if (clone.cancelled) throw new Error('cancelled');
      project = await this.options.link({ environmentId: params.environmentId, path }, params.project);
    } catch (error) {
      await this.removePlaced(environment, path);
      throw error;
    }
    status.set({ state: 'done', projectId: project.id });
  }

  private async removePlaced(environment: CloneEnvironment, path: string): Promise<void> {
    const remove = () => environment.request('files.remove', REMOVE_TIMEOUT_MS, { path });
    await remove().catch(() => {
      void environment.ready().then(remove).catch((error: unknown) => console.warn('could not remove a clone that is no Project:', error));
    });
  }

  private async fail(clone: Clone, error: unknown): Promise<void> {
    if (clone.cancelled) return;
    await this.discard(clone);
    if (!clone.cancelled) clone.status.set({ state: 'failed', error: failureText(error) });
  }

  private async discard({ environment, params }: Clone): Promise<void> {
    await environment.request('clone.discard', REMOVE_TIMEOUT_MS, { clone: params.id }).catch((error: unknown) => console.warn('could not remove an unfinished clone:', error));
  }

  private awaitFiles(clone: Clone): void {
    this.stopWaiting(clone);
    clone.waiting = this.options.clock.setTimeout(() => void this.fail(clone, new UserError('The files to copy never came, so Loom removed the clone.')), FILES_AWAITED_MS);
  }

  private stopWaiting(clone: Clone): void {
    if (clone.waiting !== undefined) this.options.clock.clearTimeout(clone.waiting);
    clone.waiting = undefined;
  }
}

function folderIn(environment: CloneEnvironment, typed: string): string {
  const path = checkRootedPath(typed, 'the folder of a clone').replace(/[/\\]+$/, '');
  if (!path.startsWith('~')) return withItsSeparators(path);
  const home = environment.home();
  if (!home) throw new UserError(`Loom doesn't know your home folder in ${environment.label}. Type the whole path.`);
  return withItsSeparators(expandHome(path, home));
}

function withItsSeparators(path: string): string {
  return /^(?:[a-z]:[/\\]|\\\\)/i.test(path) ? path.replaceAll('/', '\\') : path;
}

function checkGiven({ name, color, branchPrefix }: ClonedProject): void {
  const wrong = projectNameError(String(name)) ?? branchPrefixError(String(branchPrefix));
  if (wrong) throw new UserError(wrong);
  if (!isProjectColor(color)) throw new Error('unknown Project colour');
}

function isUnknownClone(error: unknown): boolean {
  return error instanceof BridgeRequestError && error.code === 'unknown_clone';
}

function failureText(error: unknown): string {
  if (isUnknownClone(error)) return RESTARTED;
  return error instanceof Error ? error.message : String(error);
}
