import { randomUUID } from 'node:crypto';
import type { Commands, LoomApi, Project } from '../../shared/api';
import { folderName, type CloneElsewhere, type CloneElsewhereParams, type CloneElsewhereState, type ProjectClone } from '../../shared/clones';
import { UserError } from '../../shared/errors';
import { machineOf, machineOfName, nameOnMachine, THIS_MACHINE, type MachineNumber } from '../../shared/machine-ids';
import { CLONE_FEATURE } from '../../shared/machines';
import { Topic } from '../topic';
import type { LinkedLoom, LinkedLooms } from './linked-looms';
import { checkOwnAttachments } from './send-attachments';

export type CloneCommand = Extract<keyof Commands, `clones.${string}`>;

interface Job {
  id: string;
  params: CloneElsewhereParams;
  state: CloneElsewhereState;
  leftOut: string[];
  source: MachineNumber;
  target: MachineNumber;
  stopping: AbortController;
  sessionAsked: boolean;
}

class Dismissed extends Error {}

class CloneGone extends UserError {}

export class ClonesElsewhere {
  readonly topic = new Topic<CloneElsewhere[]>([]);
  readonly commands: { [C in CloneCommand]: (params: Commands[C]['params']) => Promise<Commands[C]['result']> } = {
    'clones.start': (params) => this.start(params),
    'clones.retry': (params) => this.retry(params),
    'clones.dismiss': async ({ id }) => this.dismiss(id),
  };
  private readonly jobs = new Map<string, Job>();
  private readonly closing = new AbortController();
  private readonly drops = new Map<MachineNumber, number>();
  private readonly changed = new Set<() => void>();
  private readonly unsubscribe: () => void;
  private looms = new Map<MachineNumber, LinkedLoom>();
  private reachable = new Set<MachineNumber>();

  constructor(
    private readonly api: LoomApi,
    looms: LinkedLooms,
  ) {
    this.unsubscribe = looms.subscribe((list) => this.update(list));
  }

  close(): void {
    this.unsubscribe();
    this.closing.abort(new Dismissed());
    for (const { stopping } of this.jobs.values()) stopping.abort(new Dismissed());
  }

  private async start(params: CloneElsewhereParams): Promise<{ id: string }> {
    const job: Job = { id: randomUUID(), params, state: { state: 'cloning', phase: 'preparing' }, leftOut: [], source: machineOf(params.projectId), target: machineOfName(params.environmentId), stopping: new AbortController(), sessionAsked: false };
    for (const machine of [job.source, job.target]) this.checkCanClone(machine);
    await checkOwnAttachments(params.session.attachments);
    this.jobs.set(job.id, job);
    this.begin(job);
    return { id: job.id };
  }

  private async retry({ id }: Commands['clones.retry']['params']): Promise<void> {
    const job = this.jobs.get(id);
    if (job?.state.state !== 'failed') throw new UserError('This clone did not fail.');
    job.stopping = new AbortController();
    this.begin(job);
  }

  private dismiss(id: string): void {
    const job = this.jobs.get(id);
    if (!job) throw new UserError('This clone is over.');
    if (job.sessionAsked) throw new UserError('The clone is finished, and its Session is starting.');
    this.jobs.delete(id);
    job.stopping.abort(new Dismissed());
    this.publish();
  }

  private begin(job: Job): void {
    const { stopping } = job;
    const cloned = job.state.state === 'failed' ? job.state.clonedAs : undefined;
    this.show(job, cloned === undefined ? { state: 'cloning', phase: 'preparing' } : { state: 'starting', clonedAs: cloned });
    void this.run(job, cloned, stopping.signal).catch((error: unknown) => {
      if (error instanceof Dismissed) return;
      this.show(job, { state: 'failed', error: (error as Error).message, ...(job.state.state === 'starting' && { clonedAs: job.state.clonedAs }) });
    });
  }

  private async run(job: Job, cloned: number | undefined, signal: AbortSignal): Promise<void> {
    const projectId = cloned ?? (await this.clone(job, signal));
    this.show(job, { state: 'starting', clonedAs: projectId });
    await this.connected([job.target], signal);
    job.sessionAsked = true;
    const session = await this.api.invoke('sessions.start', { ...job.params.session, projectId }).finally(() => (job.sessionAsked = false));
    this.show(job, { state: 'started', sessionId: session.id, clonedAs: projectId });
  }

  private async clone(job: Job, signal: AbortSignal): Promise<number> {
    const { source, target, params } = job;
    const id = nameOnMachine(target, randomUUID());
    job.leftOut = [];
    const { url } = await this.steadily([source], signal, () => this.api.invoke('projects.cloneSource', { id: params.projectId }));
    if (url !== params.url) throw new UserError(`The Project's origin changed to ${url}. Go back to the form to clone from there.`);
    const files = await this.filesToCopy(job, signal);
    const project = await this.project(params.projectId);
    const known = new Set((await this.projectsThere(job, signal)).map(({ id }) => id));
    try {
      await this.steadily([target], signal, () => this.api.invoke('projects.clone', { id, url, environmentId: params.environmentId, path: params.path, project, awaitsFiles: files.length > 0 }));
      if (files.length === 0) return await this.whenDone(job, id, known, signal);
      await this.reaches(job, id, signal, (clone) => clone.state === 'awaiting-files' || undefined);
      await this.copy(job, id, files, signal);
      await this.steadily([target], signal, () => this.api.invoke('projects.finishClone', { id }));
      return await this.whenDone(job, id, known, signal);
    } catch (error) {
      this.cancelThere(target, id);
      throw error;
    }
  }

  private async project(id: number): Promise<Commands['projects.clone']['params']['project']> {
    const project = (await this.api.invoke('projects.list')).find((known) => known.id === id);
    if (!project) throw new UserError('That Project is no longer there.');
    const { name, color, branchPrefix } = project;
    return { name, color, branchPrefix };
  }

  private async filesToCopy({ source, params }: Job, signal: AbortSignal): Promise<string[]> {
    const files = new Set<string>();
    for (const { path, folder } of params.files) {
      if (!folder) {
        files.add(path);
        continue;
      }
      const { entries, truncated } = await this.steadily([source], signal, () => this.api.invoke('projects.ignoredFiles', { id: params.projectId, folder: path }));
      if (truncated) throw new UserError(`"${path}" holds too many files to copy. Untick it, or copy it yourself.`);
      for (const entry of entries) {
        if (!entry.path.startsWith(`${path}/`)) throw new UserError(`"${path}" lists a file outside it: "${entry.path}".`);
        files.add(entry.path);
      }
    }
    return [...files];
  }

  private async copy(job: Job, id: string, files: string[], signal: AbortSignal): Promise<void> {
    for (const [copied, path] of files.entries()) {
      this.show(job, { state: 'copying', copied, total: files.length });
      const written = await this.steadily([job.source, job.target], signal, () => this.copyFile(job.params.projectId, id, path, signal));
      if (!written) job.leftOut.push(path);
    }
    this.show(job, { state: 'copying', copied: files.length, total: files.length });
  }

  private async copyFile(projectId: number, id: string, path: string, signal: AbortSignal): Promise<boolean> {
    for (let offset = 0, size = 0; ; ) {
      const chunk = await this.api.invoke('projects.readIgnoredFile', { id: projectId, path, offset });
      signal.throwIfAborted();
      if (offset === 0) size = chunk.size;
      if (chunk.size !== size || offset + chunk.data.byteLength > size || (chunk.data.byteLength === 0 && offset < size)) throw new UserError(`"${path}" changed while Loom copied it. Try again.`);
      const { data, executable } = chunk;
      const { written } = await this.api.invoke('projects.writeClonedFile', { id, path, offset, data, ...(executable && { executable: true }) });
      signal.throwIfAborted();
      if (!written) return false;
      offset += data.byteLength;
      if (offset >= size) return true;
    }
  }

  private async whenDone(job: Job, id: string, known: ReadonlySet<number>, signal: AbortSignal): Promise<number> {
    try {
      return await this.reaches(job, id, signal, (clone) => (clone.state === 'done' ? clone.projectId : undefined));
    } catch (error) {
      const finished = error instanceof CloneGone ? await this.projectCloned(job, known, signal) : undefined;
      if (finished === undefined) throw error;
      return finished;
    }
  }

  private async projectCloned(job: Job, known: ReadonlySet<number>, signal: AbortSignal): Promise<number | undefined> {
    const folder = folderName(job.params.path);
    return (await this.projectsThere(job, signal)).find(({ id, checkout }) => !known.has(id) && folderName(checkout.path) === folder)?.id;
  }

  private async projectsThere({ target, params: { environmentId } }: Job, signal: AbortSignal): Promise<Project[]> {
    const projects = await this.steadily([target], signal, () => this.api.invoke('projects.list'));
    return projects.filter(({ checkout }) => checkout.environmentId === environmentId);
  }

  private reaches<T>(job: Job, id: string, signal: AbortSignal, wanted: (clone: ProjectClone) => T | undefined): Promise<T> {
    return untilAborted(signal, (resolve, reject) =>
      this.api.subscribe(
        'projectClone',
        (clone) => {
          const reached = wanted(clone);
          if (reached !== undefined) resolve(reached);
          else if (clone.state === 'failed') reject(new UserError(clone.error));
          else if (clone.state === 'gone') reject(new CloneGone(`Loom restarted on ${this.nameOf(job.target)} before the clone was finished.`));
          else if (clone.state === 'cloning' && !signal.aborted) this.show(job, clone);
        },
        { id },
      ),
    );
  }

  private cancelThere(target: MachineNumber, id: string): void {
    void this.steadily([target], this.closing.signal, () => this.api.invoke('projects.cancelClone', { id })).catch((error: unknown) => {
      if (!(error instanceof Dismissed)) console.warn('could not cancel a clone on another machine:', error);
    });
  }

  private async steadily<T>(machines: MachineNumber[], signal: AbortSignal, work: () => Promise<T>): Promise<T> {
    for (;;) {
      await this.connected(machines, signal);
      const before = this.dropsOf(machines);
      try {
        const result = await work();
        signal.throwIfAborted();
        return result;
      } catch (error) {
        signal.throwIfAborted();
        if (this.dropsOf(machines) === before) throw error;
      }
    }
  }

  private connected(machines: MachineNumber[], signal: AbortSignal): Promise<void> {
    return untilAborted(signal, (resolve, reject) => {
      const check = () => {
        if (machines.some((machine) => !this.isLinked(machine))) reject(new UserError('That machine is no longer linked.'));
        else if (machines.every((machine) => this.isConnected(machine))) resolve();
      };
      this.changed.add(check);
      check();
      return () => this.changed.delete(check);
    });
  }

  private isLinked(machine: MachineNumber): boolean {
    return machine === THIS_MACHINE || !!this.looms.get(machine)?.machine.link;
  }

  private isConnected(machine: MachineNumber): boolean {
    return machine === THIS_MACHINE || this.looms.get(machine)?.machine.link?.state === 'connected';
  }

  private nameOf(machine: MachineNumber): string {
    return this.looms.get(machine)?.machine.name ?? 'this machine';
  }

  private checkCanClone(machine: MachineNumber): void {
    if (machine === THIS_MACHINE) return;
    if (!this.isConnected(machine)) throw new UserError(`${this.nameOf(machine)} isn't connected. Try again when it is back.`);
    if (!this.looms.get(machine)!.features.has(CLONE_FEATURE)) throw new UserError(`Update Loom on ${this.nameOf(machine)} to clone a Project from here.`);
  }

  private dropsOf(machines: MachineNumber[]): number {
    return machines.reduce((total, machine) => total + (this.drops.get(machine) ?? 0), 0);
  }

  private update(looms: readonly LinkedLoom[]): void {
    this.looms = new Map(looms.map((loom) => [loom.machine.number, loom]));
    const before = this.reachable;
    this.reachable = new Set([...this.looms.keys()].filter((number) => this.isConnected(number)));
    for (const number of before) {
      if (!this.reachable.has(number)) this.drops.set(number, (this.drops.get(number) ?? 0) + 1);
    }
    for (const { source, target, stopping } of this.jobs.values()) {
      if (![source, target].every((machine) => this.isLinked(machine))) stopping.abort(new UserError('That machine is no longer linked.'));
    }
    for (const check of [...this.changed]) check();
    if (this.jobs.size > 0) this.publish();
  }

  private show(job: Job, state: CloneElsewhereState): void {
    job.state = state;
    if (this.jobs.get(job.id) === job) this.publish();
  }

  private publish(): void {
    this.topic.set([...this.jobs.values()].map((job) => this.shown(job)));
  }

  private shown({ id, params: { projectId, environmentId, path, session: { prompt } }, state, leftOut, source, target }: Job): CloneElsewhere {
    const away = state.state === 'failed' || state.state === 'started' ? undefined : [target, source].find((machine) => !this.isConnected(machine));
    return { id, projectId, environmentId, path, prompt, ...(leftOut.length > 0 && { leftOut }), ...(away !== undefined && { reconnecting: this.nameOf(away) }), ...state } as CloneElsewhere;
  }
}

function untilAborted<T>(signal: AbortSignal, wait: (resolve: (value: T) => void, reject: (error: Error) => void) => () => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let stop: (() => void) | undefined;
    let ended = false;
    const end = () => {
      ended = true;
      signal.removeEventListener('abort', abort);
      stop?.();
    };
    const abort = () => {
      end();
      reject(signal.reason as Error);
    };
    if (signal.aborted) return abort();
    signal.addEventListener('abort', abort);
    stop = wait(
      (value) => {
        end();
        resolve(value);
      },
      (error) => {
        end();
        reject(error);
      },
    );
    if (ended) stop();
  });
}
