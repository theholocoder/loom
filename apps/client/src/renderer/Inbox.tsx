import { AlarmClock, AlarmClockOff, Archive, ChevronDown, ChevronRight, CircleAlert, CircleCheck, CircleDot, CircleX, ExternalLink, GitBranch, GitPullRequest, GitPullRequestCreate, Hourglass, Inbox as InboxIcon, LoaderCircle, Mail, Pencil, Pin, X, type LucideIcon } from 'lucide-react';
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { mergeRequestRef, readCiOf, type BabysitCi, type Project, type Session } from '../shared/api';
import { countText } from '../shared/counted';
import { branchSaysMore } from '../shared/branches';
import { byProjectName, PROJECT_COLOR_NAMES } from '../shared/projects';
import { ErrorText } from './ErrorText';
import { useApi, useTopic } from './api';
import { useDates } from './dates';
import { FullAccessMark } from './FullAccessMark';
import { useNow } from './now';
import { ArchiveBar, archivePhase, archiveStepsText, ArchiveStepLine, ProjectRemoved, useArchive, useRemovedProjectIds, WorktreeMissing } from './Archive';
import { ProjectAvatar } from './ProjectAvatar';
import { groupKeyOf } from './my-forge-items';
import { ProjectGroup } from './ProjectGroup';
import { NewSessionDraftEntry, settingUp, StatusIcon, useDraftedSessionIds, type NewSessionDraft } from './Sessions';
import { NestedSessionsIcon } from './NestedSessions';
import { SessionDots } from './NestedSessionsPanel';
import { isBlocked, reasonText, SessionReason } from './SessionReason';
import { isSnoozed, SnoozeButton } from './Snooze';
import { canArchiveByShortcut, canMarkUnread, useMarkUnread, useSessionMenu } from './SessionMenu';
import { copyable } from './ContextMenu';
import { emptySidebarList, sidebarItem, sidebarList, useSidebarKeys } from './sidebar-keys';
import { useToast } from './Toast';
import { UnreadDot } from './UnreadDot';

export interface SidebarCommand {
  sessionId: number;
  run: 'archive' | 'markUnread';
}

export interface InboxProps {
  sessions: Session[];
  projectsWithRemoved: Project[];
  groupByProject: boolean;
  selectedId: number | undefined;
  onSelect: (session: Session) => void;
  newSessionShown: boolean;
  onOpenNewSessionDraft: () => void;
  onDiscardNewSessionDraft: () => void;
  command: SidebarCommand | undefined;
  onCommandDone: () => void;
}

export function InboxList({ sessions: current, projectsWithRemoved, groupByProject, selectedId, onSelect, newSessionShown, onOpenNewSessionDraft, onDiscardNewSessionDraft, command, onCommandDone }: InboxProps) {
  const keys = useSidebarKeys();
  const now = useNow();
  const drafted = useDraftedSessionIds();
  const sessions = current.map(placedWhereItWas);
  const asItIs = new Map(current.map((s) => [s.id, s]));
  const archiver = useArchive();
  const markUnread = useMarkUnread();
  const toast = useToast();
  useEffect(() => {
    if (!command) return;
    onCommandDone();
    const session = asItIs.get(command.sessionId);
    if (!session) return;
    const { applies, run } = {
      archive: { applies: canArchiveByShortcut, run: archiver.archive },
      markUnread: { applies: canMarkUnread, run: markUnread },
    }[command.run];
    if (applies(session)) run(session).catch((e: unknown) => toast.show({ message: (e as Error).message, failed: true }));
  }, [command]);
  const removedIds = useRemovedProjectIds();
  const [collapsed, setCollapsed] = useState<ReadonlySet<number>>(new Set());
  const toggleTree = (treeId: number) =>
    setCollapsed((was) => {
      const next = new Set(was);
      if (next.has(treeId)) next.delete(treeId);
      else next.add(treeId);
      return next;
    });
  const selected = sessions.find((s) => s.id === selectedId);
  const selectedTree = selected && treeOf(selected);
  useEffect(() => {
    if (selectedTree === undefined) return;
    setCollapsed((was) => {
      if (!was.has(selectedTree)) return was;
      const next = new Set(was);
      next.delete(selectedTree);
      return next;
    });
  }, [selectedId, selectedTree]);
  const { entries, pending, snoozed, working, archived } = sidebarSections(sessions);
  const blocked = entries.filter(isBlocked).length;
  const card = (session: Session, props: Partial<SessionCardProps> = {}) => (
    <SessionCard key={session.id} session={asItIs.get(session.id)!} project={projectOf(session.projectId, projectsWithRemoved)} projectRemoved={removedIds.has(session.projectId)} now={now} selected={session.id === selectedId} drafted={session.id !== selectedId && drafted.has(session.id)} onSelect={onSelect} {...props} />
  );
  const treeEntry = ({ treeId, members }: SessionTreeGroup) => {
    const title = sessions.find((s) => s.id === treeId)?.title ?? members[0]!.title;
    const open = !collapsed.has(treeId);
    return (
      <div key={`tree-${treeId}`} role="listitem" aria-label={title} className="session-tree">
        <button type="button" className="session-tree-head" {...sidebarItem(`tree-${treeId}`)} aria-expanded={open} onClick={() => toggleTree(treeId)}>
          <ChevronRight className={`sm chev${open ? ' open' : ''}`} aria-hidden="true" />
          <NestedSessionsIcon className="sm" aria-hidden="true" />
          <span className="grow ellipsis">{title}</span>
          {!open && members.some((s) => s.id !== selectedId && drafted.has(s.id)) && <DraftMark />}
          <SessionDots sessions={members} />
          <span className="session-tree-count">{members.length}</span>
        </button>
        {open && (
          <div role="list" aria-label={`${title}’s Session tree`}>
            {members.map((s) => card(s, { nested: true }))}
          </div>
        )}
      </div>
    );
  };
  const sectionCards = (label: string, list: Session[], { grouped = true } = {}) => (
    <div role="list" aria-label={label}>
      {(grouped ? sessionTrees(list) : list.map((s): SessionTreeGroup => ({ treeId: s.id, members: [s] }))).map((group) => (group.members.length > 1 ? treeEntry(group) : card(group.members[0]!)))}
    </div>
  );
  const holdsViewed = (list: Session[]) => list.some((s) => s.id === selectedId);
  const viewedCard = (label: string, list: Session[]) => holdsViewed(list) && sectionCards(label, list.filter((s) => s.id === selectedId));
  return (
    <div ref={keys} className="side-lists">
      {archiver.dialog}
      <div className="side-list">
        <NewSessionDraftEntry
          render={(draft) => (
            <div role="list" aria-label="Drafts" {...sidebarList('Drafts')}>
              <NewSessionDraftCard
                draft={draft}
                project={projectsWithRemoved.find((p) => p.id === draft.projectId)}
                selected={newSessionShown}
                onOpen={() => {
                  if (!newSessionShown) onOpenNewSessionDraft();
                }}
                onDiscard={onDiscardNewSessionDraft}
              />
            </div>
          )}
        />
        <div className="section-head">
          <InboxIcon className="sm" /> Inbox<span className="grow" />
          {blocked > 0 && <span className="blocked-count">{blocked} blocked</span>}
          {entries.length}
        </div>
        <div {...sidebarList('Inbox')}>
          {entries.length === 0 ? <div key="empty" className="empty" {...emptySidebarList}>Nothing needs you right now.</div> : groupByProject ? (
            inboxGroups(entries, projectsWithRemoved).map(({ project, sessions: grouped }) => (
              <ProjectGroup key={project.id} screen="inbox" group={groupKeyOf(project)} name={project.name} count={grouped.length} unread={grouped.some((s) => s.unread)}>
                {sectionCards(project.name, grouped)}
              </ProjectGroup>
            ))
          ) : (
            sectionCards('Inbox', entries)
          )}
        </div>
        <div className="side-keys">
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> move
          </span>
          <span>
            <kbd>→</kbd> actions
          </span>
          <span>
            <kbd>Enter</kbd> open
          </span>
        </div>
      </div>
      <div className="side-bottom">
        <Section label="Pending approval" icon={Hourglass} sessions={pending} opensOn={holdsViewed(pending)}>
          {sectionCards('Pending approval', pending)}
        </Section>
        <Section label="Snoozed" icon={AlarmClock} sessions={snoozed} collapsed={viewedCard('Snoozed', snoozed)}>
          {sectionCards('Snoozed', snoozed)}
        </Section>
        <Section label="Working" icon={LoaderCircle} sessions={working} opensOn={holdsViewed(working)}>
          {sectionCards('Working', working)}
        </Section>
        <Section label="Archived" icon={Archive} sessions={archived} shownWhenEmpty collapsed={viewedCard('Archived', archived)}>
          {sectionCards('Archived', archived, { grouped: false })}
        </Section>
      </div>
    </div>
  );
}

export function useProjectsWithRemoved(projects: Project[]): Project[] {
  const removed = useTopic('removedProjects') ?? [];
  return [...projects, ...removed.map((p) => ({ ...unknownProject(p.id), name: p.name, color: p.color }))];
}

export function placedWhereItWas(session: Session): Session {
  const { archiving } = session;
  if (session.status !== 'archived' || !archiving) return session;
  const { snoozedUntil: _, ...rest } = session;
  return { ...rest, ...archiving.before };
}

function inInbox(session: Session): boolean {
  return session.status === 'waiting' && !isSnoozed(session) && !isPendingApproval(session);
}

export function isShownInInbox(session: Session): boolean {
  return inInbox(placedWhereItWas(session));
}

export function inboxCount(sessions: Session[]): number {
  return inboxEntries(sessions.map(placedWhereItWas)).length;
}

function sidebarSections(sessions: Session[]) {
  return {
    entries: inboxEntries(sessions),
    pending: pinnedFirst(latestFirst(sessions.filter(isPendingApproval))),
    snoozed: pinnedFirst([...sessions.filter(isSnoozed)].sort((a, b) => a.snoozedUntil! - b.snoozedUntil!)),
    working: pinnedFirst(sessions.filter((s) => s.status === 'working')),
    archived: latestFirst(sessions.filter((s) => s.status === 'archived')),
  };
}

export function inboxOrder(sessions: Session[], projectsWithRemoved: Project[], groupByProject: boolean): Session[] {
  const entries = inboxEntries(sessions);
  return groupByProject ? inboxGroups(entries, projectsWithRemoved).flatMap((group) => treeOrder(group.sessions)) : treeOrder(entries);
}

export function sidebarOrder(sessions: Session[], projectsWithRemoved: Project[], groupByProject: boolean): Session[][] {
  const { pending, snoozed, working, archived } = sidebarSections(sessions);
  return [inboxOrder(sessions, projectsWithRemoved, groupByProject), treeOrder(pending), treeOrder(snoozed), treeOrder(working), archived];
}

function treeOrder(list: Session[]): Session[] {
  return sessionTrees(list).flatMap((tree) => tree.members);
}

function inboxGroups(entries: Session[], projectsWithRemoved: Project[]): { project: Project; sessions: Session[] }[] {
  return [...new Set(entries.map((s) => s.projectId))]
    .map((id) => ({ project: projectOf(id, projectsWithRemoved), sessions: entries.filter((s) => s.projectId === id) }))
    .sort((a, b) => byProjectName(a.project, b.project));
}

function inboxEntries(sessions: Session[]): Session[] {
  return latestFirst(sessions.filter(inInbox)).sort((a, b) => inboxRank(a) - inboxRank(b));
}

interface SessionTreeGroup {
  treeId: number;
  members: Session[];
}

function treeOf(session: Session): number {
  return session.treeId ?? session.id;
}

function sessionTrees(sessions: Session[]): SessionTreeGroup[] {
  const groups = new Map<number, Session[]>();
  for (const session of sessions) {
    const treeId = treeOf(session);
    groups.set(treeId, [...(groups.get(treeId) ?? []), session]);
  }
  return [...groups].map(([treeId, members]) => ({ treeId, members }));
}

const AGENT_DONE = new Set<Session['waitingReason']>(['finished', 'stopped']);

function isPendingApproval(session: Session): boolean {
  return (
    session.status === 'waiting' &&
    !isSnoozed(session) &&
    !session.worktreeMissing &&
    AGENT_DONE.has(session.waitingReason) &&
    session.mergeRequest !== undefined &&
    session.mergeRequestState === 'open' &&
    !session.babysitOff
  );
}

function latestFirst(sessions: Session[]): Session[] {
  return [...sessions].sort((a, b) => b.updatedAt - a.updatedAt);
}

function inboxRank(session: Session): number {
  return session.pinned ? 0 : isBlocked(session) ? 1 : 2;
}

function pinnedFirst(sessions: Session[]): Session[] {
  return [...sessions].sort((a, b) => Number(b.pinned ?? false) - Number(a.pinned ?? false));
}

function projectOf(id: number, projects: Project[]): Project {
  return projects.find((p) => p.id === id) ?? unknownProject(id);
}

function unknownProject(id: number): Project {
  return { id, name: `Project ${id}`, color: PROJECT_COLOR_NAMES[id % PROJECT_COLOR_NAMES.length]!, branchPrefix: '', checkout: { environmentId: '', path: '' }, forge: { state: 'unknown', checking: false } };
}

interface SessionCardProps {
  session: Session;
  project: Project;
  projectRemoved?: boolean;
  now: number;
  selected: boolean;
  drafted?: boolean;
  onSelect: (session: Session) => void;
  nested?: boolean;
}

function SessionCard({ session, project, projectRemoved = false, now, selected, drafted = false, onSelect, nested = false }: SessionCardProps) {
  const api = useApi();
  const [error, setError] = useState<string>();
  useEffect(() => {
    setError(undefined);
    setArchiveError(undefined);
  }, [session.updatedAt]);
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (selected) card.current?.scrollIntoView?.({ block: 'nearest' });
  }, [selected, session.status, session.snoozedUntil]);
  const snoozed = isSnoozed(session);
  const waiting = session.status === 'waiting';
  const { issue, mergeRequest, branch } = session;
  const setup = settingUp(session);
  const mergeRequestNumber = mergeRequest && mergeRequestRef(project.forge.kind, mergeRequest.number);
  const archiver = useArchive();
  const menu = useSessionMenu(session, setError);
  const [snoozing, setSnoozing] = useState(false);
  const archiving = session.archiving;
  const archive = archivePhase(session);
  const withRowError = (action: () => Promise<unknown>) => () => {
    setError(undefined);
    action().catch((e: unknown) => setError((e as Error).message));
  };
  const [archiveError, setArchiveError] = useState<{ text: string; startedAt: number | undefined }>();
  const archiveNow = () => {
    const startedAt = archiving?.startedAt;
    setArchiveError(undefined);
    archiver.archive(session).catch((e: unknown) => setArchiveError({ text: (e as Error).message, startedAt }));
  };
  const archiveErrorShown = archiveError && (!archiving?.error || archiveError.startedAt === archiving.startedAt) ? archiveError.text : undefined;
  const actions = archive === 'running' || archive === 'done' || !waiting || setup
    ? []
    : [
        session.worktreeMissing
          ? null
          : mergeRequest
            ? <Action key="mr" label={`Open Merge request ${mergeRequestNumber}`} icon={ExternalLink} onClick={withRowError(() => api.invoke('links.open', { url: mergeRequest.url }))} />
            : project.forge.state === 'available' && <Action key="mr" label="Create Merge request" icon={GitPullRequestCreate} onClick={withRowError(() => api.invoke('sessions.requestMergeRequest', { id: session.id }))} />,
        snoozed ? (
          <Action key="snooze" label="Wake" icon={AlarmClockOff} onClick={withRowError(() => api.invoke('sessions.snooze', { id: session.id, until: null }))} />
        ) : (
          !session.worktreeMissing && <SnoozeButton key="snooze" session={session} onOpenChange={setSnoozing} onError={setError} />
        ),
        <Action key="archive" label="Archive" icon={Archive} onClick={archiveNow} />,
        canMarkUnread(session) && <Action key="unread" label="Mark unread" icon={Mail} onClick={withRowError(() => api.invoke('sessions.setUnread', { id: session.id, unread: true }))} />,
      ].filter(Boolean);
  const blocked = !archiving && isBlocked(session);
  const showsReason = waiting && !archiving && !setup;
  const showsBranch = !!branch && (!waiting || session.workingCopy.kind === 'checkout' || branchSaysMore(branch, session, project.branchPrefix));
  const hiddenBranch = showsBranch || archiving ? undefined : branch;
  const tooltip = archiving ? (archive === 'done' ? undefined : archiveStepsText(archiving)) : [showsReason && reasonText(session), hiddenBranch && `Branch: ${hiddenBranch}`].filter(Boolean).join('\n') || undefined;
  const className = ['item', 'B-item', session.unread && 'unread', selected && 'sel', snoozing && 'menu-open', blocked && `blocked blocked-${session.waitingReason}`, nested && 'nested', setup === 'running' && 'setting-up', archive && `archive-${archive}`]
    .filter(Boolean)
    .join(' ');
  return (
    <div
      ref={card}
      role="listitem"
      aria-label={session.title}
      className={className}
      style={{ '--actions': actions.length } as CSSProperties}
      title={tooltip}
      onContextMenu={menu.onContextMenu}
    >
      <button type="button" className="open" {...sidebarItem(`session-${session.id}`)} aria-label={session.title} aria-current={selected ? 'true' : undefined} onClick={() => onSelect(session)}>
        {!nested && (
          <span className="av-badged" title={project.name}>
            <ProjectAvatar project={project} size={26} />
            {!showsReason && (
              <span className="av-status">
                <CardStatus session={session} />
              </span>
            )}
          </span>
        )}
        <div className="row-lines">
          <div className="l1">
            {nested && <CardStatus session={session} />}
            <span className="title grow ellipsis">{session.title}</span>
            {session.worktreeMissing && <WorktreeMissing />}
            {session.pinned && <PinMark />}
            {drafted && <DraftMark />}
            {session.unread && <UnreadDot />}
            {session.fullAccess && <FullAccessMark />}
            <CardTime session={session} now={now} />
          </div>
          {archiving ? (
            archive !== 'failed' && (
              <div className="l2">
                <ArchiveStepLine progress={archiving} />
              </div>
            )
          ) : (
            (showsReason || projectRemoved || issue || mergeRequest || branch || setup) && (
              <div className="l2" {...copyable('branch name', hiddenBranch)}>
                {showsReason && <SessionReason session={session} withIcon={!nested} />}
                {projectRemoved && <ProjectRemoved />}
                {setup ? (
                  <span className={setup === 'failed' ? 'st-setup-failed' : undefined}>{setup === 'failed' ? "Couldn't start" : 'Setting up…'}</span>
                ) : (
                  <>
                    {issue && <Ref title="Issue" icon={CircleDot} text={`#${issue.number}`} />}
                    {mergeRequestNumber && <MergeRequestRef session={session} text={mergeRequestNumber} />}
                    {showsBranch && <Ref title="Branch" icon={GitBranch} text={branch} copy={copyable('branch name', branch)} branch />}
                  </>
                )}
              </div>
            )
          )}
        </div>
      </button>
      {archiving && archive === 'failed' && (
        <div className="l2 archive-failure">
          <ArchiveStepLine progress={archiving} />
          <button type="button" className="retry" onClick={archiveNow}>
            Retry
          </button>
        </div>
      )}
      {archiving && <ArchiveBar progress={archiving} />}
      {error && (
        <div className="err row-error" role="alert">
          <ErrorText text={error} />
        </div>
      )}
      {archiveErrorShown && (
        <div className="err row-error" role="alert">
          <ErrorText text={archiveErrorShown} />
        </div>
      )}
      {actions.length > 0 && <div className="hover-actions">{actions}</div>}
      {archiver.dialog}
      {menu.dialogs}
    </div>
  );
}

function CardStatus({ session }: { session: Session }) {
  const archive = archivePhase(session);
  if (archive === 'failed') {
    return (
      <span className="st-failed" title="Couldn't archive" role="img" aria-label="Couldn't archive">
        <CircleAlert className="sm" />
      </span>
    );
  }
  if (archive !== 'running' && archive !== 'done') return <StatusIcon session={session} />;
  return (
    <span className="st-archived" title="Archiving" role="img" aria-label="Archiving">
      <span className="spin">
        <LoaderCircle className="sm" />
      </span>
    </span>
  );
}

function CardTime({ session, now }: { session: Session; now: number }) {
  const dates = useDates();
  const snoozed = isSnoozed(session);
  const at = snoozed ? session.snoozedUntil! : session.updatedAt;
  const full = dates.full(at);
  const { text, title, className } = snoozed
    ? { text: `until ${dates.upcoming(at, now)}`, title: `Comes back ${full}`, className: 'time' }
    : session.status === 'working'
      ? { text: elapsed(now - at), title: `Working since ${full}`, className: 'time elapsed' }
      : session.status === 'archived'
        ? { text: dates.day(at, now), title: `Archived ${full}`, className: 'time' }
        : { text: dates.agoShort(at, now), title: `Waiting since ${full}`, className: 'time' };
  return (
    <time className={className} dateTime={new Date(at).toISOString()} title={title}>
      {text}
    </time>
  );
}

const CI_LOOKS: Record<BabysitCi, { icon: LucideIcon; label: string }> = {
  pending: { icon: LoaderCircle, label: 'CI running' },
  passed: { icon: CircleCheck, label: 'CI passed' },
  failed: { icon: CircleX, label: 'CI failed' },
};

function MergeRequestRef({ session, text }: { session: Session; text: string }) {
  const ci = readCiOf(session.babysit?.ci)?.status;
  if (!ci) return <Ref title="Merge request" icon={GitPullRequest} text={text} />;
  const { icon, label } = CI_LOOKS[ci];
  return <Ref title={`Merge request, ${label}`} icon={icon} text={text} className={`ci-${ci}`} />;
}

function Ref({ title, icon: Icon, text, copy, branch = false, className }: { title: string; icon: LucideIcon; text: string; copy?: ReturnType<typeof copyable>; branch?: boolean; className?: string }) {
  return (
    <span className={[branch ? 'row ellipsis branch-ref' : 'row ref', className].filter(Boolean).join(' ')} title={title} {...copy}>
      <Icon className="sm" />
      <span className="tech ellipsis">{text}</span>
    </span>
  );
}

function Action({ label, icon: Icon, onClick }: { label: string; icon: LucideIcon; onClick: () => void }) {
  return (
    <button className="icon-btn sm" type="button" title={label} aria-label={label} onClick={onClick}>
      <Icon />
    </button>
  );
}

const MINUTE = 60_000;

function elapsed(ms: number): string {
  if (ms < MINUTE) return '<1m';
  const minutes = Math.floor(ms / MINUTE);
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function NewSessionDraftCard({ draft, project, selected, onOpen, onDiscard }: { draft: NewSessionDraft; project: Project | undefined; selected: boolean; onOpen: () => void; onDiscard: () => void }) {
  const excerpt = draft.text.trim().split('\n')[0] || draft.files.join(', ');
  return (
    <div role="listitem" aria-label="New Session draft" className={['item', 'B-item', 'draft', selected && 'sel'].filter(Boolean).join(' ')} style={{ '--actions': 1 } as CSSProperties}>
      <button type="button" className="open" {...sidebarItem('draft')} aria-label="New Session draft" aria-current={selected ? 'true' : undefined} onClick={onOpen}>
        {project ? (
          <span className="av-badged" title={project.name}>
            <ProjectAvatar project={project} size={26} />
          </span>
        ) : null}
        <div className="row-lines">
          <div className="l1">
            <span className="title grow ellipsis">New Session</span>
            <DraftMark />
          </div>
          <div className="l2">
            <span className="ellipsis">{excerpt}</span>
          </div>
        </div>
      </button>
      <div className="hover-actions">
        <Action label="Discard the draft" icon={X} onClick={onDiscard} />
      </div>
    </div>
  );
}

function DraftMark() {
  return (
    <span className="draft-mark" title="Unsent draft" role="img" aria-label="Draft">
      <Pencil className="sm" />
    </span>
  );
}

function PinMark() {
  return (
    <span className="pin-mark" title="Pinned" role="img" aria-label="Pinned">
      <Pin className="sm" />
    </span>
  );
}

function Section({ label, icon: Icon, sessions, opensOn = false, shownWhenEmpty = false, collapsed, children }: { label: string; icon: LucideIcon; sessions: Session[]; opensOn?: boolean; shownWhenEmpty?: boolean; collapsed?: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (opensOn) setOpen(true);
  }, [opensOn]);
  if (sessions.length === 0 && !shownWhenEmpty) return null;
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <div className="side-section" {...sidebarList(label)}>
      <button className="section-head" type="button" {...sidebarItem('section')} aria-label={label} aria-expanded={open} onClick={() => setOpen(!open)}>
        <Chevron className="sm" />
        <Icon className="sm" />
        {label}
        <span className="grow" />
        {sessions.some((s) => s.unread) && <UnreadDot />}
        {sessions.length}
      </button>
      {open ? children : collapsed}
    </div>
  );
}
