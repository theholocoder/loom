import { ArrowRightToLine, ChevronDown, ChevronRight, CircleHelp, Columns2, Folder, GitBranch, ListTree, MessageSquare, MessageSquareCode, RefreshCw, Rows2, SquarePen, WrapText, X, type LucideIcon } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { DEFAULT_DIFF_VIEW, DIFF_SCOPES, diffCommentRange, type DiffBaseSource, type DiffComment, type DiffCounts, type DiffFile, type DiffScope, type DiffSummary, type DiffViewSettings, type FileDiff, type ReviewThread, type Session } from '../shared/api';
import type { Theme } from '../shared/appearance';
import { ErrorText } from './ErrorText';
import { useApi, useTopic } from './api';
import { useTheme } from './appearance';
import { quoteRange, type LineRange, type Quote } from './diff-comments';
import { usePanelRequest, usePanelState } from './panel-context';
import { FileDiffView, useFocusOnceShown, type Commenting, type LineNote } from './FileDiffView';
import { askHead, askNote, ReviewNote, type ReviewNotes } from './ReviewNotes';
import { SearchPicker, type Loaded as LoadedList, type PickerOption } from './SearchPicker';
import { copyable } from './ContextMenu';
import { runsHere } from './machines';
import { ErrorAlert } from './action';

export const LARGE_FILE_LINES = 1000;
export const WIDE_CHANGES_PX = 700;
export const WATCH_INTERVAL_MS = 2_000;

const STATUS_LABEL: Record<DiffFile['status'], string> = { committed: 'committed', modified: 'modified', untracked: 'untracked' };
const SCOPE_LABEL: Record<DiffScope, string> = { all: 'All', committed: 'Committed', uncommitted: 'Uncommitted' };
const NOTHING_IN: Record<DiffScope, (base: string) => string> = {
  all: (base) => `No changes against ${base}.`,
  committed: (base) => `No commits on this branch since ${base}.`,
  uncommitted: () => 'Nothing changed since the last commit.',
};

type ReadFile = (file: DiffFile) => Promise<FileDiff | null>;

export interface DiffComments {
  pending: Array<{ index: number; comment: DiffComment; range: LineRange }>;
  add(comment: DiffComment, range: LineRange): void;
  remove(index: number): void;
}

interface ChangesFocus {
  path: string;
  n: number;
}

export function ChangesView({ session, comments, reviews }: { session: Session; comments?: DiffComments; reviews?: ReviewNotes }) {
  const [focus, setFocus] = usePanelState<ChangesFocus | undefined>('changes', 'focus', undefined);
  usePanelRequest('changes', (path) => setFocus({ path, n: (focus?.n ?? 0) + 1 }));
  return <SessionDiff key={session.id} session={session} comments={comments} reviews={reviews} focus={focus} />;
}

type LoadedDiff = { state: 'done'; summary: DiffSummary; scope: DiffScope; refreshes: number; version: number };
type Loaded = { state: 'loading' } | { state: 'error'; message: string } | LoadedDiff;

function SessionDiff({ session, comments, reviews, focus }: { session: Session; comments?: DiffComments; reviews?: ReviewNotes; focus?: ChangesFocus }) {
  const api = useApi();
  const settings = useTopic('settings');
  const theme = useTheme();
  const [view, changeView] = useDiffView(settings?.diffView);
  const live = session.status !== 'archived';
  const [scope, setScope] = useState<DiffScope>('all');
  const [refreshes, setRefreshes] = useState(0);
  const [loaded, setLoaded] = useState<Loaded>({ state: 'loading' });
  const root = useRef<HTMLDivElement>(null);
  const wide = useWide(root, WIDE_CHANGES_PX);
  const turnEnded = useTurnsEnded(session.status);
  const changed = useWorkingCopyChanges(session.id, live);
  useEffect(() => {
    let current = true;
    setLoaded((l) => (l.state === 'done' ? l : { state: 'loading' }));
    api.invoke('sessions.diff', { id: session.id, scope }).then(
      (summary) => current && setLoaded((l) => ({ state: 'done', summary, scope, refreshes, version: l.state === 'done' ? l.version + 1 : 0 })),
      (error: unknown) => current && setLoaded({ state: 'error', message: (error as Error).message }),
    );
    return () => {
      current = false;
    };
  }, [api, session.id, scope, refreshes, turnEnded, changed, live]);

  const summary = loaded.state === 'done' ? loaded.summary : undefined;
  const readOnly = !summary?.available || summary.readOnly;
  const available = summary?.available ? summary : undefined;
  const refresh = () => setRefreshes((r) => r + 1);
  const readFile = async (file: DiffFile, listed: LoadedDiff) => {
    const diff = await api.invoke('sessions.diffFile', { id: session.id, path: file.path, scope: listed.scope });
    if (!diff) setRefreshes((r) => (r === listed.refreshes ? r + 1 : r));
    return diff;
  };
  return (
    <div className="changes" ref={root}>
      <div className="changes-bar" role="toolbar" aria-label="Changes">
        {live ? <ScopeControl scope={scope} counts={available?.counts} onChange={setScope} /> : null}
        {live && scope === 'uncommitted' ? <Compared base="HEAD" scope={scope} /> : null}
        {live && available && !available.readOnly && scope !== 'uncommitted' && available.baseSource ? (
          <>
            <DiffBase session={session} base={available.base} onChanged={refresh} />
            <Compared base={available.base} source={available.baseSource} scope={scope} />
          </>
        ) : null}
        <span className="grow" />
        <DiffViewToggles view={view} onChange={changeView} />
        <button className="icon-btn sm" type="button" title="Refresh" aria-label="Refresh changes" onClick={refresh}>
          <RefreshCw />
        </button>
      </div>
      {loaded.state === 'loading' ? (
        <div className="scroll">
          <div className="diff-loading" role="status">
            Working out the changes…
          </div>
        </div>
      ) : loaded.state === 'error' ? (
        <div className="scroll">
          <div className="empty" role="alert">
            <ErrorText text={loaded.message} />
          </div>
        </div>
      ) : !loaded.summary.available ? (
        <div className="scroll">
          <div className="empty">{loaded.summary.reason}</div>
        </div>
      ) : loaded.summary.files.length === 0 ? (
        <div className="scroll">
          <div className="empty">{NOTHING_IN[loaded.scope](loaded.summary.base)}</div>
        </div>
      ) : (
        <DiffFiles
          files={loaded.summary.files}
          read={(file) => readFile(file, loaded)}
          onOpenInEditor={readOnly || !runsHere(session) ? undefined : (file) => void api.invoke('sessions.openInEditor', { id: session.id, file: file.path }).catch((error: unknown) => console.error(error))}
          comments={readOnly ? undefined : comments}
          reviews={reviews}
          wide={wide}
          patterns={settings?.diffCollapsedPatterns ?? []}
          theme={theme}
          view={view}
          onViewChange={changeView}
          version={String(loaded.version)}
          focus={focus}
        />
      )}
    </div>
  );
}

function ScopeControl({ scope, counts, onChange }: { scope: DiffScope; counts: DiffCounts | undefined; onChange: (scope: DiffScope) => void }) {
  return (
    <span className="seg" role="radiogroup" aria-label="Which changes">
      {DIFF_SCOPES.map((s) => (
        <button key={s} type="button" role="radio" className={s === scope ? 'on' : undefined} aria-checked={s === scope} onClick={() => onChange(s)}>
          {SCOPE_LABEL[s]}
          {counts?.[s] === undefined ? null : <span className="n">{counts[s]}</span>}
        </button>
      ))}
    </span>
  );
}

function DiffBase({ session, base, onChanged }: { session: Session; base: string; onChanged: () => void }) {
  const api = useApi();
  const [bases, setBases] = useState<LoadedList<PickerOption<string>[]>>();
  const [error, setError] = useState<string>();
  const load = () => {
    api.invoke('sessions.diffBases', { id: session.id }).then(
      (found) => setBases({ value: found.map((b) => ({ key: b, label: b, value: b })) }),
      (e: unknown) => setBases({ error: (e as Error).message }),
    );
  };
  const choose = async (chosen: string) => {
    setError(undefined);
    try {
      await api.invoke('sessions.setDiffBase', { id: session.id, base: chosen });
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <span className="diff-base">
      <span className="muted">vs</span>
      <SearchPicker
        label="Compared with"
        placeholder={base}
        icon={<GitBranch className="sm" />}
        noun="branches"
        loading="Listing origin's branches…"
        options={bases}
        selected={{ key: base, label: base }}
        onOpen={load}
        onChange={(chosen) => void choose(chosen)}
      />
      <ErrorAlert error={error} />
    </span>
  );
}

function Compared({ base, source, scope }: { base: string; source?: DiffBaseSource; scope: DiffScope }) {
  const tip = comparedText(base, source, scope);
  return (
    <span className="compared muted" role="note" tabIndex={0} title={tip} aria-label={tip}>
      {scope === 'uncommitted' ? (
        <>
          vs <b className="tech">last commit</b>
        </>
      ) : null}
      <CircleHelp className="sm" aria-hidden="true" />
    </span>
  );
}

export function comparedText(base: string, source: DiffBaseSource | undefined, scope: DiffScope): string {
  if (scope === 'uncommitted') return 'Compared with HEAD, the last commit: the edits not committed yet, and the new files.';
  const what =
    scope === 'committed'
      ? `Compared with ${base}: the commits since this branch left it, without the edits not committed yet.`
      : `Compared with ${base}: the commits since this branch left it, plus the edits not committed yet. This is what its Merge request shows, and more.`;
  const why: Record<DiffBaseSource, string> = {
    recorded: 'This base is kept with the branch: Loom made the branch from it, or it was picked here.',
    'created-from': "The branch's git history says it was created from it.",
    project: "It's the Project's default branch, set in Projects: where this branch started isn't known, so pick its base if it isn't this one.",
    default: "It's origin's default branch: where this branch started isn't known, so pick its base if it isn't this one.",
    local: `It's your local ${base}, which may be behind origin's: there's no origin branch to compare with here.`,
  };
  return source ? `${what} ${why[source]}` : what;
}

export function DiffViewToggles({ view, onChange }: { view: DiffViewSettings; onChange: (change: Partial<DiffViewSettings>) => void }) {
  return (
    <>
      <StateToggle label="Wrap long lines" pressed={view.wrap} onIcon={WrapText} offIcon={ArrowRightToLine} onToggle={() => onChange({ wrap: !view.wrap })} />
      <StateToggle label="Side by side" pressed={view.sideBySide} onIcon={Columns2} offIcon={Rows2} onToggle={() => onChange({ sideBySide: !view.sideBySide })} />
    </>
  );
}

export function DiffFiles(props: {
  files: DiffFile[];
  read: ReadFile;
  version: string;
  comments: DiffComments | undefined;
  reviews?: ReviewNotes;
  onOpenInEditor?: (file: DiffFile) => void;
  wide: boolean;
  patterns: string[];
  theme: Theme;
  view: DiffViewSettings;
  onViewChange: (change: Partial<DiffViewSettings>) => void;
  focus?: ChangesFocus;
}) {
  const { files, patterns, view, wide, onViewChange, reviews, focus } = props;
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const isExpanded = (file: DiffFile) => expanded[file.path] ?? !startsCollapsed(file, patterns);
  const toggle = (file: DiffFile, open = !isExpanded(file)) => setExpanded((e) => ({ ...e, [file.path]: open }));
  const prefix = useId();
  const show = (file: DiffFile) => {
    toggle(file, true);
    document.getElementById(fileId(prefix, file.path))?.scrollIntoView?.({ block: 'start' });
  };
  useEffect(() => {
    if (!focus) return;
    const file = files.find((f) => f.path === focus.path) ?? files.find((f) => f.path.endsWith(`/${focus.path}`));
    if (file) show(file);
  }, [focus, files]);
  const [query, setQuery] = useState('');
  const needle = query.trim().toLowerCase();
  const matching = useMemo(() => files.filter((file) => file.path.toLowerCase().includes(needle)), [files, needle]);
  const shown = useMemo(() => new Set(matching), [matching]);
  const treeOpen = wide || view.fileList;
  const listId = useId();
  return (
    <div className={wide ? 'ch-body wide' : 'ch-body'}>
      <div className="ch-tree">
        {wide ? null : (
          <button type="button" className="tree-head" aria-expanded={treeOpen} aria-controls={listId} onClick={() => onViewChange({ fileList: !view.fileList })}>
            {treeOpen ? <ChevronDown className="sm" /> : <ChevronRight className="sm" />}
            <ListTree className="sm" />
            <span>{needle ? `${matching.length} of ${files.length} files` : `${files.length} ${files.length === 1 ? 'file' : 'files'}`}</span>
            <span className="grow" />
            <Counts lines={totals(matching)} />
          </button>
        )}
        {treeOpen ? (
          <div className="tree-list" id={listId}>
            <input
              className="diff-search"
              type="search"
              aria-label="Filter changed files"
              placeholder="Filter files…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== 'Escape' || !query) return;
                event.preventDefault();
                setQuery('');
              }}
            />
            {matching.length === 0 ? null : <FileTree files={matching} searching={needle !== ''} threads={reviews?.threads ?? []} onPick={show} />}
          </div>
        ) : null}
      </div>
      <div className="diff-sections">
        {matching.length === 0 ? <div className="diff-note">No changed file matches “{query.trim()}”.</div> : null}
        {files.map((file) => (
          <FileSection key={file.path} {...props} id={fileId(prefix, file.path)} file={file} hidden={!shown.has(file)} expanded={isExpanded(file)} onToggle={() => toggle(file)} />
        ))}
      </div>
    </div>
  );
}

function totals(files: DiffFile[]): ChangedLines {
  return { added: files.reduce((n, f) => n + f.added, 0), removed: files.reduce((n, f) => n + f.removed, 0) };
}

function StateToggle({ label, pressed, onIcon: On, offIcon: Off, onToggle }: { label: string; pressed: boolean; onIcon: LucideIcon; offIcon: LucideIcon; onToggle: () => void }) {
  const [Current, Next] = pressed ? [On, Off] : [Off, On];
  return (
    <button className="icon-btn sm state-toggle" type="button" title={label} aria-label={label} aria-pressed={pressed} onClick={onToggle}>
      <Current className="at-rest" />
      <Next className="on-hover" />
    </button>
  );
}

type TreeFile = { path: string; name: string; file: DiffFile };
type TreeFolder = { path: string; name: string; chain: string[]; children: TreeNode[] };
type TreeNode = TreeFile | TreeFolder;

function buildTree(files: DiffFile[]): TreeNode[] {
  const root: TreeFolder = { path: '', name: '', chain: [], children: [] };
  for (const file of files) {
    const parts = file.path.split('/');
    let node = root;
    parts.forEach((name, index) => {
      const path = parts.slice(0, index + 1).join('/');
      if (index === parts.length - 1) return void node.children.push({ path, name, file });
      let folder = node.children.find((c): c is TreeFolder => 'children' in c && c.name === name);
      if (!folder) node.children.push((folder = { path, name, chain: [path], children: [] }));
      node = folder;
    });
  }
  return root.children.map(mergeSingleFolders);
}

function mergeSingleFolders(node: TreeNode): TreeNode {
  if ('file' in node) return node;
  const children = node.children.map(mergeSingleFolders);
  const [only] = children;
  if (children.length === 1 && only && 'children' in only) return { ...only, name: `${node.name}/${only.name}`, chain: [...node.chain, ...only.chain] };
  return { ...node, children };
}

function FileTree({ files, searching, threads, onPick }: { files: DiffFile[]; searching: boolean; threads: ReviewThread[]; onPick: (file: DiffFile) => void }) {
  const tree = useMemo(() => buildTree(files), [files]);
  const threadsOn = (file: DiffFile) => threads.filter((thread) => isOn(thread, file)).length;
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const isClosed = ({ chain }: TreeFolder) => !searching && chain.some((path) => closed.has(path));
  const toggle = (folder: TreeFolder) => {
    const next = new Set(closed);
    if (isClosed(folder)) folder.chain.forEach((path) => next.delete(path));
    else next.add(folder.path);
    setClosed(next);
  };
  const render = (nodes: TreeNode[], depth: number): React.ReactNode =>
    nodes.map((node) =>
      'file' in node ? (
        <li key={node.path}>
          <button type="button" className="diff-tree-row" style={{ paddingLeft: 10 + depth * 14 }} title={`${node.file.path} · ${statusLabel(node.file)}`} onClick={() => onPick(node.file)} {...copyable('path', node.file.path)}>
            <StatusBadge file={node.file} />
            <span className="name">{node.name}</span>
            <ThreadCount count={threadsOn(node.file)} />
            <Counts lines={node.file} />
          </button>
        </li>
      ) : (
        <li key={`${node.chain[0]}/`}>
          <button type="button" className="diff-tree-row folder" style={{ paddingLeft: 10 + depth * 14 }} title={node.path} aria-label={node.name} aria-expanded={!isClosed(node)} disabled={searching} onClick={() => toggle(node)}>
            {isClosed(node) ? <ChevronRight /> : <ChevronDown />}
            <Folder />
            <span className="name path">
              <ShortenedPath path={node.name} />
            </span>
          </button>
          {isClosed(node) ? null : <ul>{render(node.children, depth + 1)}</ul>}
        </li>
      ),
    );
  return (
    <nav className="diff-tree" aria-label="Changed files">
      <ul>{render(tree, 0)}</ul>
    </nav>
  );
}

const ARROW = ' → ';

function splitPath(path: string): { folders: string; name: string } {
  const slash = path.lastIndexOf('/');
  return slash > 0 ? { folders: path.slice(0, slash), name: path.slice(slash) } : { folders: '', name: path };
}

function ShortenedPath({ path, oldPath }: { path: string; oldPath?: string }) {
  const now = splitPath(path);
  const old = oldPath ? splitPath(oldPath) : undefined;
  const besideOldName = now.name.length + ARROW.length;
  const besideFolders = old ? besideOldName + old.name.length : now.name.length;
  const folders = (text: string, otherFolders = '') =>
    text && (
      <span className="path-folders" style={roomFor(text, besideFolders, otherFolders.length)}>
        {text}
      </span>
    );
  return (
    <>
      {old && (
        <>
          {folders(old.folders, now.folders)}
          <span className="path-old-name" style={roomFor(old.name, besideOldName)}>
            {old.name}
          </span>
          <span className="path-arrow">{ARROW}</span>
        </>
      )}
      {folders(now.folders, old?.folders)}
      <span className="path-name">
        {now.folders && <span className="path-slash">/</span>}
        {now.folders ? now.name.slice(1) : now.name}
      </span>
    </>
  );
}

function roomFor(text: string, beside: number, otherFolders = 0): React.CSSProperties {
  return { '--length': text.length, '--beside': beside, '--other-folders': otherFolders } as React.CSSProperties;
}

function ThreadCount({ count }: { count: number }) {
  if (!count) return null;
  const label = `${count} review ${count === 1 ? 'thread' : 'threads'}`;
  return (
    <span className="thread-count" title={label} aria-label={label}>
      <MessageSquare className="sm" aria-hidden="true" />
      {count}
    </span>
  );
}

function isOn(thread: ReviewThread, file: DiffFile): boolean {
  return thread.path === file.path || (thread.side === 'old' && thread.path === file.oldPath);
}

function statusLabel(file: DiffFile): string {
  return file.change ?? STATUS_LABEL[file.status];
}

function StatusBadge({ file }: { file: DiffFile }) {
  return <span className={`diff-status ${file.change ?? file.status}`}>{statusLabel(file)}</span>;
}

type ChangedLines = Pick<DiffFile, 'added' | 'removed'> & Partial<Pick<DiffFile, 'binary' | 'uncounted'>>;

function Counts({ lines }: { lines: ChangedLines }) {
  if (lines.binary) return <span className="diff-counts">binary</span>;
  if (lines.uncounted) return <span className="diff-counts">not counted</span>;
  return (
    <span className="diff-counts">
      <span className="add">+{lines.added}</span> <span className="del">−{lines.removed}</span>
    </span>
  );
}

type FileText = { state: 'idle' } | { state: 'loading' } | { state: 'error'; message: string } | ({ state: 'done' } & FileDiff);

function FileSection({
  id,
  file,
  hidden,
  read,
  onOpenInEditor,
  comments,
  reviews,
  expanded,
  onToggle,
  view,
  theme,
  version,
}: {
  id: string;
  file: DiffFile;
  hidden: boolean;
  read: ReadFile;
  onOpenInEditor?: (file: DiffFile) => void;
  comments: DiffComments | undefined;
  reviews?: ReviewNotes;
  expanded: boolean;
  onToggle: () => void;
  view: DiffViewSettings;
  theme: Theme;
  version: string;
}) {
  const reading = useRef(read);
  reading.current = read;
  const ref = useRef<HTMLElement>(null);
  const [visible, setVisible] = useState(typeof IntersectionObserver === 'undefined');
  const [text, setText] = useState<FileText>({ state: 'idle' });
  useEffect(() => {
    if (visible || !ref.current) return;
    const observer = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setVisible(true), { rootMargin: '400px' });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [visible]);
  useEffect(() => {
    if (!expanded || !visible || file.binary || file.uncounted) return;
    let current = true;
    setText((t) => (t.state === 'done' ? t : { state: 'loading' }));
    reading.current(file).then(
      (diff) => current && diff && setText({ state: 'done', ...diff }),
      (error: unknown) => current && setText({ state: 'error', message: (error as Error).message }),
    );
    return () => {
      current = false;
    };
  }, [file.path, file.oldPath, file.status, file.added, file.removed, file.change, expanded, visible, version]);

  const patch = text.state === 'done' ? text.text : undefined;
  const { commenting, notes } = useCommenting(file.path, patch, comments);
  const shownPath = file.oldPath ? `${file.oldPath}${ARROW}${file.path}` : file.path;
  const threads = patch === undefined ? { placed: [], elsewhere: [] } : reviewThreadNotes(file, patch, reviews, comments);

  return (
    <section className="diff-file" id={id} ref={ref} aria-label={file.path} hidden={hidden}>
      <h4>
        <button type="button" className="diff-file-toggle" title={shownPath} aria-label={shownPath} aria-expanded={expanded} onClick={onToggle}>
          {expanded ? <ChevronDown /> : <ChevronRight />}
          <span className="name path" {...copyable('path', file.path)}>
            <ShortenedPath path={file.path} oldPath={file.oldPath} />
          </span>
        </button>
        <StatusBadge file={file} />
        <Counts lines={file} />
        {onOpenInEditor && (
          <button className="icon-btn sm" type="button" title="Open in editor" aria-label={`Open ${file.path} in the editor`} onClick={() => onOpenInEditor(file)}>
            <SquarePen />
          </button>
        )}
      </h4>
      {!expanded ? null : file.binary ? (
        <div className="diff-note">Binary file</div>
      ) : text.state === 'error' ? (
        <div className="diff-note" role="alert">
          <ErrorText text={text.message} />
        </div>
      ) : text.state === 'done' ? (
        <>
          {threads.elsewhere.length ? <div className="review-notes">{threads.elsewhere}</div> : null}
          {hasHunks(text.text) ? <FileDiffView patch={text.text} theme={theme} view={view} commenting={commenting} notes={[...threads.placed, ...notes]} /> : null}
          {text.truncated ? <div className="diff-note">This diff is too large to show in full.</div> : null}
          {!text.truncated && !hasHunks(text.text) ? <div className="diff-note">No changes to its content.</div> : null}
        </>
      ) : (
        <div className="diff-note">Loading…</div>
      )}
    </section>
  );
}

function reviewThreadNotes(file: DiffFile, patch: string, reviews: ReviewNotes | undefined, comments: DiffComments | undefined): { placed: LineNote[]; elsewhere: ReactNode[] } {
  const placed: LineNote[] = [];
  const elsewhere: ReactNode[] = [];
  for (const thread of reviews?.threads ?? []) {
    if (!isOn(thread, file)) continue;
    const range: LineRange | undefined = thread.line ? { start: thread.line, end: thread.line, side: thread.side === 'old' ? 'deletions' : 'additions' } : undefined;
    const quote = range && quoteRange(file.path, patch, range);
    const moved = quote !== undefined && thread.code !== undefined && quote.lines[0]!.slice(1) !== thread.code;
    if (!quote || moved) {
      const where = !thread.line ? 'on an outdated diff' : moved ? `on line ${thread.line}, which has changed since` : `on line ${thread.line}, which this diff doesn't show`;
      elsewhere.push(<ReviewNote key={thread.id} thread={thread} reviews={reviews!} where={where} />);
      continue;
    }
    const { last, ...quoted } = quote;
    const comment = { ...quoted, note: askNote(thread) };
    const asked = comments?.pending.some((p) => p.comment.path === comment.path && p.comment.note.startsWith(askHead(thread)));
    const onAsk = comments && !asked ? () => comments.add(comment, range!) : undefined;
    placed.push({ key: `review:${thread.id}`, at: last, note: <ReviewNote thread={thread} reviews={reviews!} onAsk={onAsk} /> });
  }
  return { placed, elsewhere };
}

function useCommenting(path: string, patch: string | undefined, comments: DiffComments | undefined): { commenting?: Commenting; notes: LineNote[] } {
  const [draft, setDraft] = useState<{ quote: Quote; range: LineRange }>();
  useEffect(() => {
    setDraft((was) => {
      if (!was || patch === undefined) return undefined;
      const quote = quoteRange(path, patch, was.range);
      return quote && sameLines(quote, was.quote) ? { quote, range: was.range } : undefined;
    });
  }, [patch]);
  if (!comments || patch === undefined) return { notes: [] };
  const notes = comments.pending.flatMap(({ index, comment, range }) => {
    if (comment.path !== path) return [];
    const quote = quoteRange(path, patch, range);
    return quote && sameLines(quote, comment) ? [{ key: String(index), at: quote.last, note: <CommentNote comment={comment} onRemove={() => comments.remove(index)} /> }] : [];
  });
  const onStartComment = (range: LineRange) => {
    const quote = quoteRange(path, patch, range);
    if (quote) setDraft({ quote, range });
  };
  if (!draft) return { commenting: { onStartComment }, notes };
  const add = (note: string) => {
    const { last: _, ...quoted } = draft.quote;
    comments.add({ ...quoted, note }, draft.range);
    setDraft(undefined);
  };
  return {
    commenting: {
      onStartComment,
      draft: {
        range: draft.range,
        at: draft.quote.last,
        form: <CommentForm key={diffCommentRange(draft.quote)} quote={draft.quote} onAdd={add} onCancel={() => setDraft(undefined)} />,
      },
    },
    notes,
  };
}

function sameLines(a: Pick<DiffComment, 'lines'>, b: Pick<DiffComment, 'lines'>): boolean {
  return a.lines.join('\n') === b.lines.join('\n');
}

function CommentNote({ comment, onRemove }: { comment: DiffComment; onRemove: () => void }) {
  const range = diffCommentRange(comment);
  return (
    <div className="diff-comment note" role="note" aria-label={`Your comment on ${range}`}>
      <div className="row">
        <MessageSquareCode className="sm" />
        <b>Your comment</b>
        <span className="muted ellipsis grow">goes with your next message</span>
        <button className="icon-btn xs" type="button" title="Remove" aria-label={`Remove comment on ${range}`} onClick={onRemove}>
          <X />
        </button>
      </div>
      <div className="note-text">{comment.note}</div>
    </div>
  );
}

function CommentForm({ quote, onAdd, onCancel }: { quote: Quote; onAdd: (note: string) => void; onCancel: () => void }) {
  const [note, setNote] = useState('');
  const range = diffCommentRange(quote);
  const field = useRef<HTMLTextAreaElement>(null);
  useFocusOnceShown(field);
  const add = () => note.trim() && onAdd(note.trim());
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      onCancel();
    } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      add();
    }
  };
  return (
    <div className="diff-comment" role="group" aria-label={`Comment on ${range}`}>
      <textarea ref={field} aria-label={`Comment on ${range}`} rows={3} placeholder="Note for the agent…" value={note} onChange={(event) => setNote(event.target.value)} onKeyDown={onKeyDown} />
      <div className="row">
        <span className="tech muted ellipsis grow">{range}</span>
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
        <button className="primary" type="button" disabled={!note.trim()} onClick={add}>
          Add comment
        </button>
      </div>
    </div>
  );
}

function hasHunks(patch: string): boolean {
  return patch.startsWith('@@') || patch.includes('\n@@');
}

function fileId(prefix: string, path: string): string {
  return `diff-file-${prefix.replace(/:/g, '')}-${encodeURIComponent(path)}`;
}

export function startsCollapsed(file: DiffFile, patterns: string[]): boolean {
  if (file.binary || file.added + file.removed > LARGE_FILE_LINES) return true;
  const name = file.path.slice(file.path.lastIndexOf('/') + 1);
  return patterns.some((pattern) => globToRegExp(pattern).test(pattern.includes('/') ? file.path : name));
}

function globToRegExp(pattern: string): RegExp {
  const source = pattern
    .trim()
    .split(/(\*\*|\*|\?)/)
    .map((part) => (part === '**' ? '.*' : part === '*' ? '[^/]*' : part === '?' ? '[^/]' : part.replace(/[.+^${}()|[\]\\]/g, '\\$&')))
    .join('');
  return new RegExp(`^${source}$`);
}

export function useDiffView(stored: DiffViewSettings | undefined): [DiffViewSettings, (change: Partial<DiffViewSettings>) => void] {
  const api = useApi();
  const [local, setLocal] = useState<DiffViewSettings>();
  useEffect(() => {
    if (stored) setLocal((pending) => (pending && sameDiffView(pending, stored) ? undefined : pending));
  }, [stored]);
  const current = local ?? stored ?? DEFAULT_DIFF_VIEW;
  const change = (part: Partial<DiffViewSettings>) => {
    const next = { ...current, ...part };
    setLocal(next);
    api.invoke('settings.set', { diffView: next }).catch((error: unknown) => {
      console.error("could not keep the Changes view's layout:", error);
      setLocal((pending) => (pending && sameDiffView(pending, next) ? undefined : pending));
    });
  };
  return [current, change];
}

function sameDiffView(a: DiffViewSettings, b: DiffViewSettings): boolean {
  return a.fileList === b.fileList && a.wrap === b.wrap && a.sideBySide === b.sideBySide;
}

export function useWide(ref: RefObject<HTMLElement | null>, px: number): boolean {
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const measure = () => setWide(el.clientWidth >= px);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, px]);
  return wide;
}

function useWorkingCopyChanges(id: number, live: boolean): number {
  const api = useApi();
  const [changes, setChanges] = useState(0);
  useEffect(() => {
    if (!live) return;
    let last: string | undefined;
    let failed = false;
    let asking = false;
    let stopped = false;
    const check = () => {
      if (asking || (typeof document !== 'undefined' && document.visibilityState === 'hidden')) return;
      asking = true;
      api.invoke('sessions.diffFingerprint', { id }).then(
        (fingerprint) => {
          asking = false;
          if (stopped) return;
          if (failed || (last !== undefined && fingerprint !== last)) setChanges((n) => n + 1);
          last = fingerprint;
          failed = false;
        },
        () => {
          asking = false;
          failed = true;
        },
      );
    };
    check();
    const timer = setInterval(check, WATCH_INTERVAL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [api, id, live]);
  return changes;
}

function useTurnsEnded(status: Session['status']): number {
  const [ended, setEnded] = useState(0);
  const previous = useRef(status);
  useEffect(() => {
    if (previous.current === 'working' && status !== 'working') setEnded((n) => n + 1);
    previous.current = status;
  }, [status]);
  return ended;
}
