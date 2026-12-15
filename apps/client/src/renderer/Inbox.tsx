// The sidebar's Inbox: Waiting Sessions and Leads as one list, each card wearing
// its Project's avatar with its status on it, with Pending approval, Snoozed,
// Working and Archived Sessions in collapsed sections together at the bottom, as
// docs/prototypes/side-panels.html draws it. Every section shows the same cards.
import { AlarmClock, AlarmClockOff, Archive, ChevronDown, ChevronRight, CircleAlert, CircleCheck, CircleDot, CircleX, ExternalLink, GitBranch, GitPullRequest, GitPullRequestCreate, Hourglass, Inbox as InboxIcon, LoaderCircle, Mail, type LucideIcon } from 'lucide-react';
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { mergeRequestRef, readCiOf, type BabysitCi, type Project, type Session } from '../shared/api';
import { countText } from '../shared/counted';
import { PROJECT_COLOR_NAMES } from '../shared/projects';
import { ErrorText } from './ErrorText';
import { useApi, useTopic } from './api';
import { useDates } from './dates';
import { useNow } from './now';
import { ArchiveBar, archivePhase, archiveStepsText, ArchiveStepLine, ProjectRemoved, useArchive, useRemovedProjectIds, WorktreeMissing } from './Archive';
import { ProjectAvatar } from './ProjectAvatar';
import { settingUp, StatusIcon } from './Sessions';
import { LeadIcon, leadSessions } from './Leads';
import { SessionDots } from './LeadSessions';
import { isSnoozed, SnoozeButton } from './Snooze';
import { useSessionMenu } from './SessionMenu';
import { copyable } from './ContextMenu';

export interface InboxProps {
  sessions: Session[];
  projects: Project[];
  /** The Session open in the main pane, if any. */
  selectedId: number | undefined;
  onSelect: (session: Session) => void;
}

export function InboxList({ sessions: current, projects, selectedId, onSelect }: InboxProps) {
  const now = useNow();
  // Sections and order go by where each card was; the cards show each Session as it is.
  const sessions = current.map(placedWhereItWas);
  const asItIs = new Map(current.map((s) => [s.id, s]));
  const removed = useTopic('removedProjects');
  const removedIds = useRemovedProjectIds();
  const projectsWithRemoved = [...projects, ...(removed ?? []).map((p) => ({ ...unknownProject(p.id), name: p.name, color: p.color }))];
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(new Set());
  const setExpandedOf = (lead: Session, open: boolean) =>
    setExpanded((was) => {
      const next = new Set(was);
      if (open) next.add(lead.id);
      else next.delete(lead.id);
      return next;
    });
  const needingYou = current.filter((s) => inInbox(s) && s.status === 'waiting').length;
  const entries = inboxEntries(sessions);
  const listed = sessions.filter((s) => s.leadId === undefined);
  const pending = latestFirst(listed.filter(isPendingApproval));
  const snoozed = [...listed.filter(isSnoozed)].sort((a, b) => a.snoozedUntil! - b.snoozedUntil!);
  const working = listed.filter((s) => s.status === 'working' && !s.lead);
  const archived = latestFirst(listed.filter((s) => s.status === 'archived'));
  const viewedLeadId = sessions.find((s) => s.id === selectedId)?.leadId;
  const card = (session: Session, props: Partial<SessionCardProps> = {}) => (
    <SessionCard key={session.id} session={asItIs.get(session.id)!} project={projectOf(session.projectId, projectsWithRemoved)} projectRemoved={removedIds.has(session.projectId)} now={now} selected={session.id === selectedId} onSelect={onSelect} {...props} />
  );
  const leadEntry = (lead: Session) => {
    const own = leadSessions(lead, sessions);
    const open = expanded.has(lead.id);
    const shown = open ? own : own.filter((s) => inInbox(s) || s.id === selectedId);
    const hidden = own.length - shown.length;
    return (
      <div key={lead.id} role="listitem" aria-label={lead.title} className="lead-entry">
        {card(lead, { listItem: false, pill: { sessions: own, expanded: open, onToggle: () => setExpandedOf(lead, !open) } })}
        {shown.length > 0 && (
          <>
            <div role="list" aria-label={`${lead.title}’s Sessions`}>
              {shown.map((s) => card(s, { nested: true }))}
            </div>
            {hidden > 0 && (
              <button type="button" className="more-sessions" onClick={() => setExpandedOf(lead, true)}>
                + {countText(hidden, 'more Session')}
              </button>
            )}
          </>
        )}
      </div>
    );
  };
  const sectionCards = (label: string, list: Session[]) => (
    <div role="list" aria-label={label}>
      {list.map((session) => (session.lead ? leadEntry(session) : card(session)))}
    </div>
  );
  const holdsViewed = (list: Session[]) => list.some((s) => s.id === selectedId || s.id === viewedLeadId);
  const viewedArchived = archived.filter((s) => s.id === selectedId || s.id === viewedLeadId);
  return (
    <>
      {/* The Inbox scrolls in the space between the search box and the sections below. */}
      <div className="side-list">
        <div className="section-head">
          <InboxIcon className="sm" /> Inbox<span className="grow" />
          {needingYou}
        </div>
        {entries.length === 0 ? <div className="empty">Nothing needs you right now.</div> : sectionCards('Inbox', entries)}
      </div>
      <div className="side-bottom">
        <Section label="Pending approval" icon={Hourglass} sessions={pending} opensOn={holdsViewed(pending)}>
          {sectionCards('Pending approval', pending)}
        </Section>
        <Section label="Snoozed" icon={AlarmClock} sessions={snoozed} opensOn={holdsViewed(snoozed)}>
          {sectionCards('Snoozed', snoozed)}
        </Section>
        <Section label="Working" icon={LoaderCircle} sessions={working} opensOn={holdsViewed(working)}>
          {sectionCards('Working', working)}
        </Section>
        {/* Archived Sessions pile up, so viewing one leaves the section collapsed, showing just its card. */}
        <Section label="Archived" icon={Archive} sessions={archived} opensOn={false} collapsed={viewedArchived.length > 0 && sectionCards('Archived', viewedArchived)}>
          {sectionCards('Archived', archived)}
        </Section>
      </div>
    </>
  );
}

/** The Session as its card is placed: archived but its archive not over, or failed, where it was, until the card has left or archiving goes again. */
function placedWhereItWas(session: Session): Session {
  const { archiving } = session;
  if (session.status !== 'archived' || !archiving) return session;
  const { snoozedUntil: _, ...rest } = session;
  return { ...rest, ...archiving.before };
}

/** Whether the Session is in the Inbox: a Working Lead, or Waiting, neither Snoozed nor Pending approval, and a Lead's only while held on an Approval request. */
function inInbox(session: Session): boolean {
  if (session.lead && session.status === 'working') return true;
  return session.status === 'waiting' && !isSnoozed(session) && !isPendingApproval(session) && (session.leadId === undefined || session.waitingReason === 'approval');
}

/** The Leads and Sessions not started by one in the order the Inbox lists them: what `j` and `k` step through, and Ctrl+1 to Ctrl+9 count. */
export function inboxOrder(sessions: Session[]): Session[] {
  return inboxEntries(sessions).filter((s) => s.leadId === undefined);
}

function inboxEntries(sessions: Session[]): Session[] {
  const waiting = sessions.filter(inInbox);
  const underWaitingLead = (s: Session) => waiting.some((lead) => lead.id === s.leadId);
  const entries = waiting.filter((s) => !underWaitingLead(s));
  const leads = entries.filter((s) => s.lead).sort((a, b) => a.createdAt - b.createdAt || a.id - b.id);
  return [...leads, ...latestFirst(entries.filter((s) => !s.lead))];
}

/** Waiting reasons that leave nothing for the user to do but wait on the Merge request's reviewers: the agent's run ended as it should. */
const AGENT_DONE = new Set<Session['waitingReason']>(['finished', 'stopped']);

/**
 * Whether the Session is Pending approval: Waiting, not Snoozed, its agent
 * finished or stopped, its worktree there, and its open Merge request watched
 * by Babysit, read or not. Feedback, a question or anything else that needs
 * the user brings it back to the Inbox.
 */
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

/** The Project with this id, or a stand-in until the projects topic reports it. */
function projectOf(id: number, projects: Project[]): Project {
  return projects.find((p) => p.id === id) ?? unknownProject(id);
}

/** Stands in for a Project the projects topic hasn't reported yet. */
function unknownProject(id: number): Project {
  return { id, name: `Project ${id}`, color: PROJECT_COLOR_NAMES[id % PROJECT_COLOR_NAMES.length]!, branchPrefix: '', checkout: { environmentId: '', path: '' }, forge: { state: 'unknown', checking: false } };
}

interface SessionCardProps {
  session: Session;
  project: Project;
  /** Whether the user removed its Project. */
  projectRemoved?: boolean;
  now: number;
  selected: boolean;
  onSelect: (session: Session) => void;
  listItem?: boolean;
  nested?: boolean;
  pill?: SessionsPillProps;
}

interface SessionsPillProps {
  sessions: Session[];
  expanded: boolean;
  onToggle: () => void;
}

/** Waiting reasons the agent can't go on from without the user (an Approval request, a question), which their cards make stand out. */
const NEEDS_YOU = new Set<Session['waitingReason']>(['question', 'approval']);

/** A Session's card, the same in every section: its Project's avatar wearing its status, title, unread and time, then its issue, Merge request and branch. */
function SessionCard({ session, project, projectRemoved = false, now, selected, onSelect, listItem = true, nested = false, pill }: SessionCardProps) {
  const api = useApi();
  const [error, setError] = useState<string>();
  // A failure is about the Session as it was; once its status changes, it's stale.
  useEffect(() => {
    setError(undefined);
    setArchiveError(undefined);
  }, [session.updatedAt]);
  const card = useRef<HTMLDivElement>(null);
  // The Session being viewed stays in sight, wherever its card moves.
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
  /** A click handler running a card action, saying on the card why it failed. */
  const withRowError = (action: () => Promise<unknown>) => () => {
    setError(undefined);
    action().catch((e: unknown) => setError((e as Error).message));
  };
  /**
   * Why archiving from the card failed, apart from its other actions' errors:
   * shown unless the archive it asked for began and its failure shows on the
   * card instead, telling archives apart by when they began.
   */
  const [archiveError, setArchiveError] = useState<{ text: string; startedAt: number | undefined }>();
  const archiveNow = () => {
    const startedAt = archiving?.startedAt;
    setArchiveError(undefined);
    archiver.archive(session).catch((e: unknown) => setArchiveError({ text: (e as Error).message, startedAt }));
  };
  const archiveErrorShown = archiveError && (!archiving?.error || archiveError.startedAt === archiving.startedAt) ? archiveError.text : undefined;
  // Only a Waiting Session's card has actions, unless its setup failed; the others have their right-click menu. Archiving, it has none: its badge spins.
  const actions = archive === 'running' || archive === 'done' || !waiting || setup
    ? []
    : [
        // A Session whose worktree is missing can only be archived.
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
        !session.worktreeMissing && !session.unread && <Action key="unread" label="Mark unread" icon={Mail} onClick={withRowError(() => api.invoke('sessions.setUnread', { id: session.id, unread: true }))} />,
      ].filter(Boolean);
  const needsYou = waiting && !snoozed && NEEDS_YOU.has(session.waitingReason);
  const className = ['item', 'B-item', session.unread && 'unread', selected && 'sel', snoozing && 'menu-open', needsYou && 'needs-you', nested && 'nested', nested && inInbox(session) && 'surfaced', pill && 'lead', setup === 'running' && 'setting-up', archive && `archive-${archive}`]
    .filter(Boolean)
    .join(' ');
  return (
    <div
      ref={card}
      role={listItem ? 'listitem' : undefined}
      aria-label={listItem ? session.title : undefined}
      className={className}
      style={{ '--actions': actions.length } as CSSProperties}
      title={archiving && archive !== 'done' ? archiveStepsText(archiving) : undefined}
      onContextMenu={menu.onContextMenu}
    >
      <button type="button" className="open" aria-label={session.title} aria-current={selected ? 'true' : undefined} onClick={() => onSelect(session)}>
        <div className="l1">
          {nested ? (
            <CardStatus session={session} />
          ) : (
            <span className="av-badged" title={project.name}>
              <ProjectAvatar project={project} size={26} />
              <span className="av-status">
                <CardStatus session={session} />
              </span>
            </span>
          )}
          <span className="title grow ellipsis">{session.title}</span>
          {session.worktreeMissing && <WorktreeMissing />}
          {session.unread && <UnreadDot />}
          <CardTime session={session} now={now} />
        </div>
        {/* Archiving, the step running takes the second line's place. */}
        {archiving ? (
          archive !== 'failed' && (
            <div className="l2">
              <ArchiveStepLine progress={archiving} />
            </div>
          )
        ) : (
          (projectRemoved || pill || issue || mergeRequest || branch || setup) && (
            <div className="l2">
              {projectRemoved && <ProjectRemoved />}
              {pill ? (
                <LeadLine sessions={pill.sessions} />
              ) : setup ? (
                <span className={setup === 'failed' ? 'st-setup-failed' : undefined}>{setup === 'failed' ? "Couldn't start" : 'Setting up…'}</span>
              ) : (
                <>
                  {issue && <Ref title="Issue" icon={CircleDot} text={`#${issue.number}`} />}
                  {mergeRequestNumber && <MergeRequestRef session={session} text={mergeRequestNumber} />}
                  {branch && <Ref title="Branch" icon={GitBranch} text={branch} copy={copyable('branch name', branch)} branch />}
                </>
              )}
            </div>
          )
        )}
      </button>
      {/* The failure sits outside the open button, to hold its Retry. */}
      {archiving && archive === 'failed' && (
        <div className="l2 archive-failure">
          <ArchiveStepLine progress={archiving} />
          <button type="button" className="retry" onClick={archiveNow}>
            Retry
          </button>
        </div>
      )}
      {archiving && <ArchiveBar progress={archiving} />}
      {pill && pill.sessions.length > 0 && <SessionsPill {...pill} />}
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

/** The card's status icon; while archiving runs, a spinner; once it failed, an alert, red as the error under it. */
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

function LeadLine({ sessions }: { sessions: Session[] }) {
  return (
    <>
      <span className="row">
        <LeadIcon className="sm" aria-hidden="true" />
        Lead
      </span>
      <Ref title="Merge requests of its Sessions" icon={GitPullRequest} text={String(sessions.filter((s) => s.mergeRequest).length)} />
    </>
  );
}

function SessionsPill({ sessions, expanded, onToggle }: SessionsPillProps) {
  const label = `${expanded ? 'Hide' : 'Show'} its Sessions`;
  return (
    <button type="button" className={expanded ? 'sessions-pill expanded' : 'sessions-pill'} title={label} aria-label={label} aria-expanded={expanded} onClick={onToggle}>
      <SessionDots sessions={sessions} />
      {sessions.length}
      <ChevronRight className="sm" aria-hidden="true" />
    </button>
  );
}

/**
 * When the card's Session wakes (Snoozed), how long it has run (Working),
 * when it was archived (Archived), or how long it has been Waiting.
 */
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

/** How a card's Merge request wears the state of its CI, as Babysit last read it. */
const CI_LOOKS: Record<BabysitCi, { icon: LucideIcon; label: string }> = {
  pending: { icon: LoaderCircle, label: 'CI running' },
  passed: { icon: CircleCheck, label: 'CI passed' },
  failed: { icon: CircleX, label: 'CI failed' },
};

/** A card's Merge request, its icon saying whether its CI is running, passed or failed. */
function MergeRequestRef({ session, text }: { session: Session; text: string }) {
  const ci = readCiOf(session.babysit?.ci)?.status;
  if (!ci) return <Ref title="Merge request" icon={GitPullRequest} text={text} />;
  const { icon, label } = CI_LOOKS[ci];
  return <Ref title={`Merge request, ${label}`} icon={icon} text={text} className={`ci-${ci}`} />;
}

/** One of a card's issue, Merge request and branch. */
function Ref({ title, icon: Icon, text, copy, branch = false, className }: { title: string; icon: LucideIcon; text: string; copy?: ReturnType<typeof copyable>; branch?: boolean; className?: string }) {
  // The branch gives way, cut short with an ellipsis; the numbers keep their room.
  return (
    <span className={[branch ? 'row ellipsis' : 'row ref', className].filter(Boolean).join(' ')} title={title} {...copy}>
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

/** How long a Working Session has run: "<1m", "4m", "1h 12m". */
function elapsed(ms: number): string {
  if (ms < MINUTE) return '<1m';
  const minutes = Math.floor(ms / MINUTE);
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** The mark of news the user hasn't opened yet. */
function UnreadDot() {
  return <span className="unread-dot" role="img" aria-label="Unread" />;
}

/**
 * A collapsible sidebar section (Pending approval, Snoozed, Working, Archived) below the Inbox,
 * showing `children` when open and `collapsed`, if any, when not. It opens
 * when `opensOn` turns true: when the Session being viewed moves in.
 */
function Section({ label, icon: Icon, sessions, opensOn, collapsed, children }: { label: string; icon: LucideIcon; sessions: Session[]; opensOn: boolean; collapsed?: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (opensOn) setOpen(true);
  }, [opensOn]);
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <>
      <button className="section-head" type="button" aria-label={label} aria-expanded={open} onClick={() => setOpen(!open)}>
        <Chevron className="sm" />
        <Icon className="sm" />
        {label}
        <span className="grow" />
        {sessions.some((s) => s.unread) && <UnreadDot />}
        {sessions.length}
      </button>
      {open ? children : collapsed}
    </>
  );
}
