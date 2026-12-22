import { GitMerge, TriangleAlert } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ciErrorOf, mergeRequestRef, readCiOf, squashTitle, type ForgeKind, type MergeRequestCi, type MergeRequestDetails } from '../shared/api';
import { ErrorText } from './ErrorText';
import { countText } from '../shared/counted';
import { ErrorAlert } from './action';
import { changesRequestedBy } from './MergeReadiness';

export function SquashAndMergeDialog({
  kind,
  details,
  ci,
  failed,
  onConfirm,
  onCancel,
}: {
  kind: ForgeKind | undefined;
  details: MergeRequestDetails;
  ci: MergeRequestCi | undefined;
  failed: { title: string; error: string } | undefined;
  onConfirm: (title: string) => void;
  onCancel: () => void;
}) {
  const ids = useId();
  const [title, setTitle] = useState(() => failed?.title ?? squashTitle(kind, details));
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => cancel.current?.focus(), []);
  const ref = mergeRequestRef(kind, details.number);
  const failing = readCiOf(ci)?.checks.filter((check) => check.state === 'failed').map((check) => check.name) ?? [];
  const askingForChanges = changesRequestedBy(details.reviews);
  const warnings: { about: string; text: ReactNode }[] = [];
  if (ciErrorOf(ci) !== undefined) warnings.push({ about: 'unreadable', text: "Loom couldn't read the CI checks." });
  if (failing.length) warnings.push({ about: 'failing', text: <FailedChecks names={failing} /> });
  if (askingForChanges.length) warnings.push({ about: 'changes', text: `${listed(askingForChanges)} asked for changes.` });
  return createPortal(
    <div
      className="scrim"
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        onCancel();
      }}
    >
      <div className="card modal merge-dialog" role="alertdialog" aria-modal="true" aria-labelledby={`${ids}-title`} aria-describedby={`${ids}-text`}>
        <div className="card-head">
          <GitMerge className="sm" />
          <h3 id={`${ids}-title`}>
            Squash and merge <span className="tech">{ref}</span>?
          </h3>
        </div>
        <p id={`${ids}-text`}>
          {countText(details.commits, 'commit', details.moreCommits)} will be squashed into one commit on <span className="tech">{details.targetBranch}</span>:
        </p>
        <input aria-label="Squash commit title" className="tech" value={title} onChange={(event) => setTitle(event.target.value)} />
        {warnings.length > 0 && (
          <div className="warnings">
            {warnings.map(({ about, text }) => (
              <p key={about} className="warnline">
                <TriangleAlert className="sm" />
                <span>{text}</span>
              </p>
            ))}
            <p className="warnline">Merge anyway?</p>
          </div>
        )}
        <ErrorAlert error={failed?.error} />
        <div className="row modal-actions">
          <button ref={cancel} type="button" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="primary" disabled={!title.trim()} onClick={() => onConfirm(title)}>
            <GitMerge className="sm" />
            Squash and merge
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function FailedChecks({ names }: { names: string[] }) {
  return (
    <>
      {'CI failed on '}
      {names.map((name, i) => (
        <span key={`${name}:${i}`}>
          {i > 0 && ', '}
          <span className="tech">{name}</span>
        </span>
      ))}
      .
    </>
  );
}

function listed(names: string[]): string {
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}
