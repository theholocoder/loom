import { RotateCw, TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { LeftoverWorktree, UnsavedWork } from '../shared/api';
import { ErrorText } from './ErrorText';
import { useApi, useTopic } from './api';
import { unsavedWorkSummary } from './Archive';
import { useToast } from './Toast';
import { ErrorAlert, useAction } from './action';

export function LeftoverWorktrees() {
  const api = useApi();
  const leftovers = useTopic('leftoverWorktrees') ?? [];
  const projects = useTopic('projects') ?? [];
  const { busy: looking, error, run } = useAction();
  const lookAgain = () => run(() => api.invoke('worktrees.findLeftovers'));
  const projectName = (id: number) => projects.find((p) => p.id === id)?.name ?? '';
  return (
    <div className="leftover-worktrees">
      {leftovers.length === 0 ? (
        <p className="muted">No leftover worktrees.</p>
      ) : (
        <ul className="leftover-list" aria-label="Leftover worktrees">
          {leftovers.map((leftover) => (
            <LeftoverRow key={`${leftover.projectId}:${leftover.path}`} leftover={leftover} projectName={projectName(leftover.projectId)} />
          ))}
        </ul>
      )}
      <div className="row">
        <button type="button" disabled={looking} onClick={lookAgain}>
          <RotateCw className="sm" />
          Look again
        </button>
      </div>
      <ErrorAlert error={error} />
    </div>
  );
}

function LeftoverRow({ leftover, projectName }: { leftover: LeftoverWorktree; projectName: string }) {
  const api = useApi();
  const [unsaved, setUnsaved] = useState<UnsavedWork | undefined>();
  const { busy, error, run } = useAction();
  const remove = (discard: boolean) =>
    run(async () => {
      const result = await api.invoke('worktrees.removeLeftover', { projectId: leftover.projectId, path: leftover.path, ...(discard && { discard }) });
      setUnsaved(result.removed ? undefined : result.unsavedWork);
    });
  const work = unsaved ?? leftover.unsavedWork;
  return (
    <li className="leftover" aria-label={leftover.path}>
      <div className="grow">
        <div className="tech">{leftover.path}</div>
        <div className="muted">
          {[projectName, leftover.branch ?? 'no branch'].filter(Boolean).join(' · ')}
          {work && ` · ${unsavedWorkSummary(work)}`}
        </div>
        {unsaved && (
          <p className="warn" role="alert">
            <TriangleAlert className="sm warn-icon" /> {lostText(unsaved, leftover.branch)}
          </p>
        )}
        <ErrorAlert error={error} />
      </div>
      {unsaved ? (
        <div className="row">
          <button type="button" onClick={() => setUnsaved(undefined)}>
            Cancel
          </button>
          <button type="button" className="danger" disabled={busy} onClick={() => remove(true)}>
            Discard and remove
          </button>
        </div>
      ) : (
        <button type="button" disabled={busy} onClick={() => remove(false)}>
          Remove
        </button>
      )}
    </li>
  );
}

function lostText(work: UnsavedWork, branch: string | undefined): string {
  if (work.detached) return `It has ${unsavedWorkSummary(work)} on no branch, all lost if it is removed.`;
  const commits = work.unpushedCommits && branch ? ` Its commits stay on ${branch}.` : '';
  return `It has uncommitted changes, lost if it is removed.${commits}`;
}

export function useLeftoverNotice(review: () => void) {
  const leftovers = useTopic('leftoverWorktrees');
  const toast = useToast();
  const told = useRef(false);
  useEffect(() => {
    if (told.current || !leftovers?.length) return;
    told.current = true;
    const count = leftovers.length === 1 ? 'a leftover worktree' : `${leftovers.length} leftover worktrees`;
    toast.show({ message: `Loom found ${count} that no Session works in.`, action: { label: 'Review', run: review }, background: true });
  }, [leftovers]);
}
