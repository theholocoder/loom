import { useRef } from 'react';
import { forgeName as forgeNameOf, type DiffFile, type DiffViewSettings, type ForgeKind, type MergeRequestDiff } from '../shared/api';
import { ErrorText } from './ErrorText';
import { useTopic } from './api';
import { useTheme } from './appearance';
import { DiffFiles, DiffViewToggles, useDiffView, useWide, WIDE_CHANGES_PX, type DiffComments } from './Changes';
import type { ForgeReadState } from './forge-read';
import type { ReviewNotes } from './ReviewNotes';

export interface DiffLayout {
  view: DiffViewSettings;
  onChange: (change: Partial<DiffViewSettings>) => void;
}

export function MergeRequestDiffView({
  read,
  forge,
  comments,
  reviews,
  layout,
  onRefresh,
}: {
  read: ForgeReadState<MergeRequestDiff>;
  forge: ForgeKind | undefined;
  comments?: DiffComments;
  reviews?: ReviewNotes;
  layout?: DiffLayout;
  onRefresh: () => void;
}) {
  const settings = useTopic('settings');
  const theme = useTheme();
  const [ownView, changeOwnView] = useDiffView(settings?.diffView);
  const { view, onChange: changeView } = layout ?? { view: ownView, onChange: changeOwnView };
  const root = useRef<HTMLDivElement>(null);
  const wide = useWide(root, WIDE_CHANGES_PX);
  const forgeName = forgeNameOf(forge);
  const diff = read.value;
  const byPath = new Map(diff?.files.map((file) => [file.path, file]));
  return (
    <div className="changes mr-diff" ref={root}>
      {(!layout || diff?.moreFiles) && (
        <div className="changes-bar" role={layout ? undefined : 'toolbar'} aria-label={layout ? undefined : 'Merge request diff'}>
          {diff?.moreFiles && <span className="muted more-files">{`${forgeName} listed only the first ${diff.files.length} files.`}</span>}
          <span className="grow" />
          {!layout && <DiffViewToggles view={view} onChange={changeView} />}
        </div>
      )}
      {read.error && (
        <div className="err mr-diff-error" role="alert">
          <ErrorText text={`Couldn't read the diff from ${forgeName}: ${read.error}`}>
            {' '}
            <button type="button" className="link" onClick={onRefresh}>
              Try again
            </button>
          </ErrorText>
        </div>
      )}
      {!diff ? (
        !read.error && (
          <div className="scroll">
            <div className="diff-loading" role="status">
              Reading the diff from {forgeName}…
            </div>
          </div>
        )
      ) : diff.files.length === 0 ? (
        <div className="scroll">
          <div className="empty">This Merge request changes no file.</div>
        </div>
      ) : (
        <DiffFiles
          files={diff.files}
          read={(file: DiffFile) => {
            const found = byPath.get(file.path);
            return found ? Promise.resolve({ text: found.text, truncated: found.truncated }) : Promise.reject(new Error(`${file.path} is no longer in the diff.`));
          }}
          version={String(read.at)}
          comments={comments}
          reviews={reviews}
          wide={wide}
          patterns={settings?.diffCollapsedPatterns ?? []}
          theme={theme}
          view={view}
          onViewChange={changeView}
        />
      )}
    </div>
  );
}
