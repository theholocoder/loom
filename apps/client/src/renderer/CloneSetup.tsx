import { Folder } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import type { EnvironmentStatus, Project } from '../shared/api';
import { folderInUse, isTickedByDefault, type CloneElsewhereParams, type CloneFolder, type IgnoredEntry, type IgnoredFiles } from '../shared/clones';
import { NATIVE_ENVIRONMENT_ID } from '../shared/environment-ids';
import { machineOfName, nameOnMachine, type MachineNumber } from '../shared/machine-ids';
import { useApi, useTopic } from './api';
import { sizeLabel } from './Attachments';
import { ErrorText } from './ErrorText';
import { Select } from './Popover';
import type { Loaded } from './SearchPicker';

const TYPING_SETTLES_MS = 300;

export interface ClonePick {
  environmentId: string;
  path?: string;
}

export type Ticks = Record<string, boolean>;

export const cloneOn = (machine: MachineNumber): ClonePick => ({ environmentId: nameOnMachine(machine, NATIVE_ENVIRONMENT_ID) });

export interface CloneSetup {
  source: Loaded<{ url: string }>;
  folder: Loaded<CloneFolder>;
  ignored: Loaded<IgnoredFiles>;
  held: boolean;
  lookAgain: () => void;
  destination: () => Pick<CloneElsewhereParams, 'environmentId' | 'url' | 'path' | 'files'>;
}

const isTicked = (ticks: Ticks, entry: IgnoredEntry) => ticks[entry.path] ?? isTickedByDefault(entry);

function useLoaded<T>(key: string | undefined, load: () => Promise<T>, settlesIn = 0): Loaded<T> {
  const [kept, setKept] = useState<{ key: string; loaded: Loaded<T> }>();
  useEffect(() => {
    if (key === undefined) return setKept(undefined);
    let stale = false;
    const keep = (loaded: Loaded<T>) => !stale && setKept({ key, loaded });
    const timer = setTimeout(() => {
      load().then(
        (value) => keep({ value }),
        (error: unknown) => keep({ error: (error as Error).message }),
      );
    }, settlesIn);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [key]);
  return kept && kept.key === key ? kept.loaded : undefined;
}

export function useCloneSetup(project: Project | undefined, pick: ClonePick | undefined, ticks: Ticks, reachable: boolean): CloneSetup {
  const api = useApi();
  const id = pick && reachable ? project?.id : undefined;
  const [looks, setLooks] = useState(0);
  const sourceKey = id === undefined ? undefined : `${looks}:${id}`;
  const source = useLoaded(sourceKey, () => api.invoke('projects.cloneSource', { id: id! }));
  const ignored = useLoaded(sourceKey, () => api.invoke('projects.ignoredFiles', { id: id! }));
  const url = source && 'value' in source ? source.value.url : undefined;
  const typed = pick?.path?.trim();
  const folderKey = pick && url !== undefined && typed !== '' ? JSON.stringify([looks, pick.environmentId, url, typed]) : undefined;
  const folder = useLoaded(
    folderKey,
    () => api.invoke('projects.cloneFolder', { environmentId: pick!.environmentId, url: url!, ...(typed !== undefined && { path: typed }) }),
    typed === undefined ? 0 : TYPING_SETTLES_MS,
  );
  const free = folder && 'value' in folder && !folder.value.inUse ? folder.value : undefined;
  return {
    source,
    folder,
    ignored,
    held: pick !== undefined && (!free || !ignored),
    lookAgain: () => setLooks((n) => n + 1),
    destination: () => ({
      environmentId: pick!.environmentId,
      url: url!,
      path: free!.path,
      files: ignored && 'value' in ignored ? ignored.value.entries.filter((entry) => isTicked(ticks, entry)).map(({ path, folder: isFolder }) => ({ path, ...(isFolder && { folder: true }) })) : [],
    }),
  };
}

export function CloneRows({ pick, ticks, setup, machineName, inWorktree, onChange, onTicks }: { pick: ClonePick; ticks: Ticks; setup: CloneSetup; machineName: string; inWorktree: boolean; onChange: (pick: ClonePick) => void; onTicks: (ticks: Ticks) => void }) {
  const { source, folder, ignored, lookAgain } = setup;
  const machine = machineOfName(pick.environmentId);
  const environments = useTopic('environments')?.filter(({ id }) => machineOfName(id) === machine) ?? [];
  const noteId = useId();
  const suggested = folder && 'value' in folder ? folder.value.path : '';
  const problem = problemOf(pick, setup);
  return (
    <>
      {environments.length > 1 && (
        <>
          <span className="setup-key">Environment</span>
          <div className="setup-value">
            <Select
              variant="compact"
              label="Environment"
              value={pick.environmentId}
              options={environments.map((environment: EnvironmentStatus) => ({ value: environment.id, label: environment.label }))}
              onChange={(environmentId) => onChange({ ...pick, environmentId, path: undefined })}
            />
          </div>
        </>
      )}
      <span className="setup-key">Clone into</span>
      <div className="setup-value">
        <label className="pick clone-folder">
          <Folder className="sm" />
          <input
            className="tech"
            aria-label={`Folder on ${machineName}`}
            placeholder={problem ? '' : 'Finding a folder…'}
            spellCheck={false}
            value={pick.path ?? suggested}
            aria-invalid={problem ? true : undefined}
            aria-describedby={problem ? noteId : undefined}
            onChange={(event) => onChange({ ...pick, path: event.target.value })}
          />
        </label>
      </div>
      {problem && (
        <div className="setup-note err" role="alert" id={noteId}>
          <ErrorText text={problem} />
          <LookAgain onClick={lookAgain} />
        </div>
      )}
      {source && 'value' in source && <IgnoredFilesRow ignored={ignored} onLookAgain={lookAgain} inWorktree={inWorktree} isTicked={(entry) => isTicked(ticks, entry)} onTick={(path, on) => onTicks({ ...ticks, [path]: on })} />}
    </>
  );
}

function LookAgain({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" onClick={onClick}>
      Look again
    </button>
  );
}

function problemOf({ path }: ClonePick, { source, folder }: CloneSetup): string | undefined {
  if (source && 'error' in source) return source.error;
  if (path !== undefined && !path.trim()) return 'Type the folder to clone into.';
  if (folder && 'error' in folder) return folder.error;
  if (folder && folder.value.inUse) return folderInUse(folder.value.path);
  return undefined;
}

function IgnoredFilesRow({ ignored, onLookAgain, inWorktree, isTicked, onTick }: { ignored: Loaded<IgnoredFiles>; onLookAgain: () => void; inWorktree: boolean; isTicked: (entry: IgnoredEntry) => boolean; onTick: (path: string, on: boolean) => void }) {
  if (ignored && 'value' in ignored && ignored.value.entries.length === 0) return null;
  return (
    <>
      <span className="setup-key top">Files to send</span>
      {!ignored ? (
        <div className="setup-value muted" role="status">
          Listing the files git ignores…
        </div>
      ) : 'error' in ignored ? (
        <div className="setup-note err" role="alert">
          <ErrorText text={`Loom couldn't list the files git ignores, so none is sent: ${ignored.error}`} />
          <LookAgain onClick={onLookAgain} />
        </div>
      ) : (
        <div className="clone-files">
          <span className="muted">Git ignores these, so a clone doesn't have them. Only those you tick are read and sent.</span>
          {inWorktree && <span className="muted">They go in the clone's checkout. A new worktree gets those the repository's .worktreeinclude names.</span>}
          <ul aria-label="Files to send">
            {ignored.value.entries.map((entry) => (
              <li key={entry.path}>
                <label className="check">
                  <input type="checkbox" checked={isTicked(entry)} onChange={(event) => onTick(entry.path, event.target.checked)} />
                  <span className="tech ellipsis" title={entry.path}>
                    {entry.folder ? `${entry.path}/` : entry.path}
                  </span>
                  <span className="muted">
                    {entry.atLeast && 'over '}
                    {sizeLabel(entry.size)}
                  </span>
                </label>
              </li>
            ))}
          </ul>
          {ignored.value.truncated && <span className="muted">There are more. Copy those yourself if the Session needs them.</span>}
        </div>
      )}
    </>
  );
}
