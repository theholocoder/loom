import { FolderDown, LoaderCircle, OctagonX } from 'lucide-react';
import { useEffect, useRef, type CSSProperties } from 'react';
import type { Project } from '../shared/api';
import { folderName, type CloneElsewhere, type ClonePhase } from '../shared/clones';
import { machineOfName } from '../shared/machine-ids';
import { ErrorAlert, useAction } from './action';
import { useApi, useTopic } from './api';
import { inSentence } from './machines';
import { useSessionPlaces } from './session-places';
import { sidebarItem, sidebarList } from './sidebar-keys';
import { useToast } from './Toast';

const PHASES: Record<ClonePhase, string> = {
  preparing: 'Getting ready to clone',
  receiving: 'Receiving the repository',
  resolving: 'Putting it together',
  'checking-out': 'Writing its files',
};

export type StartedClone = Extract<CloneElsewhere, { state: 'started' }>;

const NONE: CloneElsewhere[] = [];

export function useClones(): CloneElsewhere[] {
  return useTopic('clones') ?? NONE;
}

function progressOf(clone: CloneElsewhere): string {
  if (clone.reconnecting !== undefined) return `Reconnecting to ${clone.reconnecting}…`;
  switch (clone.state) {
    case 'cloning':
      return clone.percent === undefined ? `${PHASES[clone.phase]}…` : `${PHASES[clone.phase]}… ${clone.percent}%`;
    case 'copying':
      return `Sending your files… ${clone.copied} of ${clone.total}`;
    case 'starting':
    case 'started':
      return 'Starting the Session…';
    case 'failed':
      return clone.clonedAs === undefined ? "Couldn't clone" : "Couldn't start the Session";
  }
}

function isUnderWay({ state }: CloneElsewhere): boolean {
  return state !== 'failed' && state !== 'started';
}

function ProgressIcon({ clone }: { clone: CloneElsewhere }) {
  if (clone.state === 'failed') return <OctagonX className="sm st-setup-failed" />;
  return (
    <span className="spin">
      <LoaderCircle className="sm" />
    </span>
  );
}

export function useStartedClones(shownId: string | undefined, onStarted: (clone: StartedClone, shown: boolean) => void): void {
  const api = useApi();
  const clones = useClones();
  const toast = useToast();
  const places = useSessionPlaces();
  const projects = useTopic('projects');
  const handled = useRef(new Set<string>());
  useEffect(() => {
    for (const clone of clones) {
      if (clone.state !== 'started' || handled.current.has(clone.id)) continue;
      handled.current.add(clone.id);
      const project = projects?.find(({ id }) => id === clone.clonedAs);
      if (project) places.remember(project);
      onStarted(clone, clone.id === shownId);
      if (clone.leftOut) toast.show({ message: `Not sent, since the repository has its own: ${clone.leftOut.join(', ')}`, background: true });
      api.invoke('clones.dismiss', { id: clone.id }).catch((error: unknown) => console.error('could not drop a finished clone:', error));
    }
  }, [clones]);
}

export function CloneList({ projects, shownId, onOpen }: { projects: Project[]; shownId: string | undefined; onOpen: (id: string) => void }) {
  const clones = useClones().filter(({ state }) => state !== 'started');
  if (clones.length === 0) return null;
  return (
    <div role="list" aria-label="Clones" {...sidebarList('Clones')}>
      {clones.map((clone) => (
        <div key={clone.id} role="listitem" className={['item', 'B-item', clone.id === shownId && 'sel'].filter(Boolean).join(' ')} style={{ '--actions': 0 } as CSSProperties}>
          <button type="button" className="open" {...sidebarItem(`clone-${clone.id}`)} aria-current={clone.id === shownId ? 'true' : undefined} onClick={() => onOpen(clone.id)}>
            <div className="row-lines">
              <div className="l1">
                <ProgressIcon clone={clone} />
                <span className="title grow ellipsis">{projects.find(({ id }) => id === clone.projectId)?.name ?? folderName(clone.path)}</span>
              </div>
              <div className="l2">
                <span className="ellipsis">{progressOf(clone)}</span>
              </div>
            </div>
          </button>
        </div>
      ))}
    </div>
  );
}

export function CloneView({ clone, project, askBackToForm, onBackToForm, onLeave }: { clone: CloneElsewhere; project: Project | undefined; askBackToForm: (go: () => void) => void; onBackToForm: () => void; onLeave: () => void }) {
  const api = useApi();
  const places = useSessionPlaces();
  const { busy, error, run } = useAction();
  const machine = machineOfName(clone.environmentId);
  const name = project?.name ?? folderName(clone.path);
  const where = inSentence(machine, places.nameOf(machine));
  const failed = clone.state === 'failed';
  const dismiss = (then: () => void) =>
    void run(async () => {
      await api.invoke('clones.dismiss', { id: clone.id });
      then();
    });
  const backToForm = () => askBackToForm(() => dismiss(onBackToForm));
  return (
    <main className="main" aria-label="Clone">
      <div className="main-head">
        <h1>
          {name} on {where}
        </h1>
      </div>
      <div className="chat setup-chat">
        {clone.prompt && (
          <div className="msg user">
            <div className="bubble">{clone.prompt}</div>
          </div>
        )}
        <section className={failed ? 'setup-card failed' : 'setup-card'} aria-label="Setup">
          <h4>
            {failed ? <ProgressIcon clone={clone} /> : <FolderDown className="sm" />}
            {failed ? (clone.clonedAs === undefined ? `Couldn't clone ${name} on ${where}` : `${name} is cloned, but its Session couldn't start`) : `Cloning ${name} on ${where}`}
          </h4>
          <div className="tech muted">{clone.path}</div>
          {isUnderWay(clone) && (
            <div className="row" role="status">
              <ProgressIcon clone={clone} />
              <span>{progressOf(clone)}</span>
            </div>
          )}
          {isUnderWay(clone) && <p className="muted">Your prompt starts on its own once this is done. You can leave this page, but keep Loom open.</p>}
          {failed && <ErrorAlert error={clone.error} />}
          <div className="setup-actions">
            {failed && (
              <>
                <button type="button" className="primary" disabled={busy} onClick={() => void run(() => api.invoke('clones.retry', { id: clone.id }))}>
                  Try again
                </button>
                <button type="button" disabled={busy} onClick={backToForm}>
                  Back to the form
                </button>
                <button type="button" disabled={busy} onClick={() => dismiss(onLeave)}>
                  Discard
                </button>
              </>
            )}
            {isUnderWay(clone) && (
              <button type="button" disabled={busy} onClick={backToForm}>
                Cancel
              </button>
            )}
          </div>
          <ErrorAlert error={error} />
        </section>
      </div>
    </main>
  );
}
