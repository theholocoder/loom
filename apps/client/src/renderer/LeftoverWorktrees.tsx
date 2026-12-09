// The leftover worktrees in Settings: worktrees under the worktree root that
// no Session works in, each removed only when the user says so (its branch
// kept), unsaved work asked about first. Also the toast that says, once a
// launch, that Loom found some.
import { RotateCw, TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { LeftoverWorktree, UnsavedWork } from '../shared/api';
import { ErrorText } from './ErrorText';
import { useApi, useTopic } from './api';
import { unsavedWorkSummary } from './Archive';
import { useToast } from './Toast';

/** The leftover worktrees Loom found, each to remove, and a way to look again. */
export function LeftoverWorktrees() {
  const api = useApi();
  const leftovers = useTopic('leftoverWorktrees') ?? [];
  const projects = useTopic('projects') ?? [];
  const [looking, setLooking] = useState(false);
  const [error, setError] = useState<string>();
  const lookAgain = () => {
    setError(undefined);
    setLooking(true);
    api
      .invoke('worktrees.findLeftovers')
      .catch((e: unknown) => setError((e as Error).message))
      .finally(() => setLooking(false));
  };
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
      {error && (
        <div className="err" role="alert">
          <ErrorText text={error} />
        </div>
      )}
    </div>
  );
}

/** One leftover worktree: where it is, its Project and branch, what it holds unsaved, and Remove. */
function LeftoverRow({ leftover, projectName }: { leftover: LeftoverWorktree; projectName: string }) {
  const api = useApi();
  const [unsaved, setUnsaved] = useState<UnsavedWork | undefined>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const remove = (discard: boolean) => {
    setError(undefined);
    setBusy(true);
    api
      .invoke('worktrees.removeLeftover', { projectId: leftover.projectId, path: leftover.path, ...(discard && { discard }) })
      .then((result) => setUnsaved(result.removed ? undefined : result.unsavedWork))
      .catch((e: unknown) => setError((e as Error).message))
      .finally(() => setBusy(false));
  };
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
        {error && (
          <div className="err" role="alert">
            <ErrorText text={error} />
          </div>
        )}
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

/** What removing the worktree loses: its uncommitted changes, and its commits too when they are on no branch. */
function lostText(work: UnsavedWork, branch: string | undefined): string {
  if (work.detached) return `It has ${unsavedWorkSummary(work)} on no branch, all lost if it is removed.`;
  const commits = work.unpushedCommits && branch ? ` Its commits stay on ${branch}.` : '';
  return `It has uncommitted changes, lost if it is removed.${commits}`;
}

/** Says once a launch, in a toast, that Loom found leftover worktrees; `review` opens them in Settings. */
export function useLeftoverNotice(review: () => void) {
  const leftovers = useTopic('leftoverWorktrees');
  const toast = useToast();
  const told = useRef(false);
  useEffect(() => {
    if (told.current || !leftovers?.length) return;
    told.current = true;
    const count = leftovers.length === 1 ? 'a leftover worktree' : `${leftovers.length} leftover worktrees`;
    toast.show({ message: `Loom found ${count} that no Session works in.`, action: { label: 'Review', run: review } });
  }, [leftovers]);
}
