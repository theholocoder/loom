import {
  CircleCheck,
  CircleDot,
  CircleMinus,
  CircleX,
  Clock,
  CodeXml,
  Copy,
  Ellipsis,
  FileDiff,
  GitBranch,
  GitPullRequest,
  GitPullRequestCreate,
  Info,
  LoaderCircle,
  MessageSquare,
  PanelBottom,
  PanelRight,
  SquareTerminal,
} from 'lucide-react';
import { useEffect, useRef, type Dispatch, type ReactNode, type RefObject, type SetStateAction } from 'react';
import { awaitsWorktree, usesGit, ciErrorOf, mergeRequestRef, readCiOf, type BabysitCi, type DiffStat, type ForgeLink, type Project, type RemovedProject, type Session } from '../shared/api';
import { NestedSessionsChip } from './NestedSessionsPanel';
import { useApi } from './api';
import { useDates } from './dates';
import { HeaderArchive, ProjectRemoved, WorktreeMissing } from './Archive';
import { GlanceChip, GlanceStrip, useChipAnchor } from './GlanceStrip';
import { copyable, copyText, MenuButtonMenu, type ContextMenuSection } from './ContextMenu';
import { IssueSearch } from './IssuePicker';
import { Popover } from './Popover';
import { projectColor } from './ProjectAvatar';
import { attempt } from './attempt';
import { ScheduleChip } from './Schedules';
import { openable, SessionDetails } from './SessionDetails';
import { MachineTag, runsHere, useMachineRunning } from './machines';
import { RenameSession, type SessionMenu } from './SessionMenu';
import { SnoozeMenu } from './Snooze';
import { ErrorText } from './ErrorText';
import { canActOnForge, CHECK_STATES, checksSummary, ENDED_LOOKS } from './MergeRequestLooks';
import { countText } from '../shared/counted';
import { ServersChip, useServers } from './Servers';
import { SubagentsChip } from './Subagents';
import { UsageChip } from './UsageChip';

type HeaderAnchor = 'title' | 'menu';
export type DetailsAnchor = HeaderAnchor | 'branch';

export type HeaderPopover =
  | { kind: 'details'; from: DetailsAnchor }
  | { kind: 'checks' }
  | { kind: 'issue' }
  | { kind: 'menu' }
  | { kind: 'subagents' }
  | { kind: 'servers' }
  | { kind: 'usage' }
  | { kind: 'more' }
  | { kind: 'snooze' }
  | { kind: 'rename' };

export interface StatusLook {
  label: string;
  icon: ReactNode;
  className: string;
}

export function SessionHeader({
  session,
  project,
  removedProject,
  status,
  flags,
  popover,
  onPopover,
  side,
  dock,
  menu,
  trail,
  onShowChanges,
  onShowMergeRequest,
  onShowBrowser,
  onShowIssue,
  onShowSessions,
  onOpenSubagent,
  onArchive,
  onError,
  children,
}: {
  session: Session;
  project: Project | undefined;
  removedProject: RemovedProject | undefined;
  status: StatusLook;
  flags?: ReactNode;
  popover: HeaderPopover | undefined;
  onPopover: Dispatch<SetStateAction<HeaderPopover | undefined>>;
  side?: { shown: boolean; onToggle: () => void };
  dock?: { shown: boolean; onToggle: () => void };
  menu: SessionMenu;
  trail?: ReactNode;
  onShowChanges: () => void;
  onShowMergeRequest: (at?: 'reviews') => void;
  onShowBrowser: () => void;
  onShowIssue: () => void;
  onShowSessions: () => void;
  onOpenSubagent: (subagentId: string) => void;
  onArchive: () => void;
  onError: (message: string | undefined) => void;
  children?: ReactNode;
}) {
  const api = useApi();
  const anchors: Record<HeaderAnchor, RefObject<HTMLButtonElement | null>> = {
    title: useRef<HTMLButtonElement>(null),
    menu: useRef<HTMLButtonElement>(null),
  };
  const servers = useServers(session);
  const serversShown = !!servers?.length;
  useEffect(() => {
    if (!serversShown && popover?.kind === 'servers') onPopover(undefined);
  }, [serversShown, popover?.kind, onPopover]);
  const close = () => onPopover(undefined);
  const noWorktree = awaitsWorktree(session);
  const hasGit = usesGit(session, project);
  const details = popover?.kind === 'details' ? popover.from : undefined;
  const toggleDetails = (from: DetailsAnchor) => onPopover(details === from ? undefined : { kind: 'details', from });
  const machine = useMachineRunning(session.id);
  const canOpen = openable(session);
  const run = (command: 'sessions.openInEditor' | 'sessions.openInTerminal') => attempt(onError, () => api.invoke(command, { id: session.id }));
  const menuSections = (): ContextMenuSection[] => [
    [
      { label: 'Session details…', icon: Info, shortcut: 'sessionDetails', run: () => onPopover({ kind: 'details', from: 'menu' }) },
      ...(runsHere(session)
        ? [
            { label: 'Open in editor', icon: CodeXml, shortcut: 'openInEditor' as const, disabled: !canOpen, run: () => run('sessions.openInEditor') },
            { label: 'Open in terminal', icon: SquareTerminal, disabled: !canOpen, run: () => run('sessions.openInTerminal') },
          ]
        : []),
      ...(hasGit ? [{ label: 'Copy branch name', icon: Copy, disabled: !session.branch, run: () => session.branch && copyText(session.branch) }] : []),
    ],
    ...menu.sections(),
  ];
  const shownProject = project ?? removedProject;
  const strip = { moreOpen: popover?.kind === 'more', onMoreOpen: (open: boolean) => onPopover((now) => (open ? { kind: 'more' } : now?.kind === 'more' ? undefined : now)), onContextMenu: menu.onContextMenu };

  return (
    <>
      <div className="main-head session-head" role="region" aria-label="Session header" onContextMenu={menu.onContextMenu}>
        <div className="head-line">
          <h1 className="ellipsis">
            <button
              ref={anchors.title}
              type="button"
              className="title-btn ellipsis"
              title={`${session.title} · Session details`}
              aria-haspopup="dialog"
              aria-expanded={details === 'title'}
              onClick={() => toggleDetails('title')}
            >
              {session.title}
            </button>
          </h1>
          {shownProject && (
            <span className="proj-tag" title="Project" style={{ background: `color-mix(in srgb, ${projectColor(shownProject)} 16%, transparent)` }}>
              <span className="proj-dot" aria-hidden style={{ background: projectColor(shownProject) }} />
              {shownProject.name}
            </span>
          )}
          <MachineTag id={session.id} />
          {removedProject && <ProjectRemoved />}
          <span className={`${status.className} chip`} role="status" aria-label="Session status" title={status.label}>
            {status.icon}
            {status.label}
          </span>
          {machine?.reconnecting && (
            <span className="chip reconnecting" role="status" aria-label="Connection">
              <LoaderCircle className="sm" aria-hidden="true" />
              {`Reconnecting to ${machine.name}…`}
            </span>
          )}
          {session.worktreeMissing && <WorktreeMissing />}
          {flags}
        </div>
        <HeaderArchive session={session} onArchive={onArchive} />
        {side && (
          <button
            className="icon-btn"
            type="button"
            title={side.shown ? 'Hide the Side area' : 'Show the Side area'}
            aria-label={side.shown ? 'Hide the Side area' : 'Show the Side area'}
            aria-expanded={side.shown}
            aria-controls="session-side"
            onClick={side.onToggle}
          >
            <PanelRight />
          </button>
        )}
        {dock && (
          <button
            className="icon-btn"
            type="button"
            title={dock.shown ? 'Hide the Dock' : 'Show the Dock'}
            aria-label={dock.shown ? 'Hide the Dock' : 'Show the Dock'}
            aria-expanded={dock.shown}
            aria-controls="session-dock"
            onClick={dock.onToggle}
          >
            <PanelBottom />
          </button>
        )}
        <button
          ref={anchors.menu}
          className="icon-btn"
          type="button"
          title="More actions"
          aria-label="More actions"
          aria-haspopup="menu"
          aria-expanded={popover?.kind === 'menu'}
          onClick={() => onPopover(popover?.kind === 'menu' ? undefined : { kind: 'menu' })}
        >
          <Ellipsis />
        </button>
        {popover?.kind === 'menu' && <MenuButtonMenu anchor={anchors.menu} label="Session actions" sections={menuSections()} onClose={close} />}
        {details && details !== 'branch' && <SessionDetails session={session} project={project} anchor={anchors[details]} onClose={close} onError={onError} />}
        {popover?.kind === 'snooze' && <SnoozeMenu anchor={anchors.title} session={session} onClose={close} onError={onError} />}
        {popover?.kind === 'rename' && <RenameSession anchor={anchors.title} session={session} onClose={close} onError={onError} />}
        {children}
      </div>
      {trail ?? (noWorktree ? (
        (session.issue || session.scheduleId !== undefined) && (
          <GlanceStrip {...strip}>
            <ScheduleChip session={session} />
            <IssueChip session={session} project={project} open={popover?.kind === 'issue'} onPopover={onPopover} onShow={onShowIssue} onError={onError} />
          </GlanceStrip>
        )
      ) : (
        <GlanceStrip {...strip}>
          {hasGit && <BranchChip session={session} project={project} open={details === 'branch'} onToggle={() => toggleDetails('branch')} onError={onError} />}
          <ScheduleChip session={session} />
          <IssueChip session={session} project={project} open={popover?.kind === 'issue'} onPopover={onPopover} onShow={onShowIssue} onError={onError} />
          <MergeRequestChip session={session} project={project} popover={popover} onPopover={onPopover} onShow={onShowMergeRequest} onError={onError} />
          {hasGit && <ChangesChip stat={session.diffStat} onClick={onShowChanges} />}
          <UsageChip session={session} project={project} open={popover?.kind === 'usage'} onToggle={() => onPopover(popover?.kind === 'usage' ? undefined : { kind: 'usage' })} />
          <NestedSessionsChip parent={session} onShow={onShowSessions} />
          <SubagentsChip
            session={session}
            open={popover?.kind === 'subagents'}
            onToggle={() => onPopover(popover?.kind === 'subagents' ? undefined : { kind: 'subagents' })}
            onOpen={(subagentId) => {
              close();
              onOpenSubagent(subagentId);
            }}
          />
          <ServersChip session={session} servers={servers} open={popover?.kind === 'servers'} onToggle={() => onPopover(popover?.kind === 'servers' ? undefined : { kind: 'servers' })} onShowBrowser={onShowBrowser} onError={onError} />
          <BackgroundCommandsChip count={session.backgroundCommands} />
        </GlanceStrip>
      ))}
    </>
  );
}

function BranchChip({ session, project, open, onToggle, onError }: { session: Session; project: Project | undefined; open: boolean; onToggle: () => void; onError: (message: string | undefined) => void }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const anchor = useChipAnchor('branch', trigger);
  return (
    <>
      <GlanceChip id="branch">
        <button
          ref={trigger}
          type="button"
          title={session.branch ? `${session.branch} · Session details` : 'Session details'}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={onToggle}
          {...copyable('branch name', session.branch)}
        >
          <GitBranch className="sm" />
          {session.branch ? <span className="tech branch">{session.branch}</span> : <span className="muted">No branch yet</span>}
        </button>
      </GlanceChip>
      {open && <SessionDetails session={session} project={project} anchor={anchor} onClose={onToggle} onError={onError} />}
    </>
  );
}

function BackgroundCommandsChip({ count }: { count: number | undefined }) {
  if (!count) return null;
  return (
    <GlanceChip id="commands">
      <span className="g-static" title="Commands the agent left running in the background. The Session is Working until they end.">
        <SquareTerminal className="sm" />
        {countText(count, 'Background command')}
      </span>
    </GlanceChip>
  );
}

function ChangesChip({ stat, onClick }: { stat: DiffStat | undefined; onClick: () => void }) {
  if (!stat || stat.files === 0) {
    return (
      <GlanceChip id="changes" quiet={!!stat}>
        <button type="button" title="Show Changes" aria-label={stat ? 'Show changes: no changes' : 'Show changes'} onClick={onClick}>
          <FileDiff className="sm" />
          {stat ? 'No changes' : 'Changes'}
        </button>
      </GlanceChip>
    );
  }
  return (
    <GlanceChip id="changes">
      <button type="button" title="Show Changes" aria-label={`Show changes: ${diffStatLabel(stat)}`} onClick={onClick}>
        <span className="diff-stat">
          <FileDiff className="sm" />
          <span className="files">{filesText(stat)}</span>
          <span className="add">+{stat.added}</span>
          <span className="del">−{stat.removed}</span>
        </span>
      </button>
    </GlanceChip>
  );
}

function filesText(stat: DiffStat): string {
  return `${stat.files} ${stat.files === 1 ? 'file' : 'files'}`;
}

function diffStatLabel(stat: DiffStat): string {
  return `${filesText(stat)}, ${stat.added} added, ${stat.removed} removed`;
}

function IssueChip({
  session,
  project,
  open,
  onPopover,
  onShow,
  onError,
}: {
  session: Session;
  project: Project | undefined;
  open: boolean;
  onPopover: (popover: HeaderPopover | undefined) => void;
  onShow: () => void;
  onError: (message: string | undefined) => void;
}) {
  const api = useApi();
  const trigger = useRef<HTMLButtonElement>(null);
  const anchor = useChipAnchor('issue', trigger);
  const { issue } = session;
  if (issue) {
    return (
      <GlanceChip id="issue">
        <button type="button" title={`Issue #${issue.number}`} aria-controls="session-side" onClick={onShow}>
          <CircleDot className="sm" />
          <span className="tech">#{issue.number}</span>
        </button>
      </GlanceChip>
    );
  }
  if (!project || !canActOnForge(session, project)) return null;
  const link = ({ number, url }: ForgeLink) => attempt(onError, () => api.invoke('sessions.linkIssue', { id: session.id, issue: { number, url } }));
  return (
    <GlanceChip id="issue" quiet>
      <button ref={trigger} type="button" aria-haspopup="dialog" aria-expanded={open} onClick={() => onPopover(open ? undefined : { kind: 'issue' })}>
        <CircleDot className="sm" />
        Link issue
      </button>
      {open && <IssueSearch project={project} anchor={anchor} onPick={link} onClose={() => onPopover(undefined)} />}
    </GlanceChip>
  );
}

const CI_LOOKS: Record<BabysitCi, { label: string; icon: ReactNode; tone: string }> = {
  passed: { label: 'CI passed', icon: <CircleCheck className="sm" />, tone: 'tone-passed' },
  failed: { label: 'CI failed', icon: <CircleX className="sm" />, tone: 'tone-failed' },
  pending: { label: 'CI running', icon: <Clock className="sm" />, tone: 'tone-pending' },
};

const CI_HEADINGS: Record<BabysitCi, string> = { passed: 'All checks have passed', failed: 'Some checks failed', pending: 'Checks are running' };

function MergeRequestChip({
  session,
  project,
  popover,
  onPopover,
  onShow,
  onError,
}: {
  session: Session;
  project: Project | undefined;
  popover: HeaderPopover | undefined;
  onPopover: (popover: HeaderPopover | undefined) => void;
  onShow: (at?: 'reviews') => void;
  onError: (message: string | undefined) => void;
}) {
  const ciTrigger = useRef<HTMLButtonElement>(null);
  const ciAnchor = useChipAnchor('merge-request', ciTrigger);
  const { mergeRequest, mergeRequestState: state } = session;
  if (!mergeRequest && !canActOnForge(session, project)) return null;
  const ref = mergeRequest && mergeRequestRef(project?.forge.kind, mergeRequest.number);
  const ended = state === 'merged' || state === 'closed' ? ENDED_LOOKS[state] : undefined;
  const { ci: lastCi, reviews } = session.babysit ?? {};
  const unreadable = ciErrorOf(lastCi) !== undefined;
  const { status: ci, checks = [] } = readCiOf(lastCi) ?? {};
  const showsCi = mergeRequest && !ended && (ci !== undefined || checks.length > 0 || unreadable);
  const ciLook = ci ? CI_LOOKS[ci] : { label: unreadable ? 'CI unknown' : 'Checks', icon: <CircleMinus className="sm" />, tone: 'muted' };
  const discussed = mergeRequest && !ended && reviews && (reviews.reviews || reviews.comments) ? reviews : undefined;
  const discussion = discussed && (discussed.reviews ? countText(discussed.reviews, 'review') : countText(discussed.comments, 'comment'));
  const [discussionCount, discussionNoun] = discussion?.split(' ') ?? [];
  return (
    <GlanceChip id="merge-request" quiet={!mergeRequest}>
      <button type="button" title={ref ? `Merge request ${ref}` : 'No Merge request yet'} aria-label={ref ? `Merge request ${ref}` : 'No Merge request yet'} aria-controls="session-side" onClick={() => onShow()}>
        {mergeRequest ? (
          <>
            {ended ? <span className={ended.tone}>{ended.icon}</span> : <GitPullRequest className="sm" />}
            <span className="tech">{ref}</span>
            {ended && <span className={ended.tone}>{ended.label}</span>}
          </>
        ) : (
          <>
            <GitPullRequestCreate className="sm" />
            Merge request
          </>
        )}
      </button>
      {showsCi && (
        <>
          <button ref={ciTrigger} type="button" title={session.babysit?.stale ? `${ciLook.label} (may be out of date)` : ciLook.label} aria-label={ciLook.label} aria-haspopup="dialog" aria-expanded={popover?.kind === 'checks'} onClick={() => onPopover(popover?.kind === 'checks' ? undefined : { kind: 'checks' })}>
            <span className={`row ${ciLook.tone}`}>
              {ciLook.icon}
              <span className="ci-label">{ciLook.label}</span>
            </span>
          </button>
          {popover?.kind === 'checks' && <ChecksPopover session={session} anchor={ciAnchor} onClose={() => onPopover(undefined)} onError={onError} />}
        </>
      )}
      {discussed && (
        <button type="button" title={discussed.changesRequested ? `${discussion}, changes requested` : discussion} aria-label={`${discussion}${discussed.changesRequested ? ', changes requested' : ''}: show them`} aria-controls="session-side" onClick={() => onShow('reviews')}>
          <span className={discussed.changesRequested ? 'row tone-pending' : 'row'}>
            <MessageSquare className="sm" />
            <span>
              {discussionCount}
              <span className="noun"> {discussionNoun}</span>
            </span>
          </span>
        </button>
      )}
    </GlanceChip>
  );
}

function ChecksPopover({ session, anchor, onClose, onError }: { session: Session; anchor: RefObject<HTMLElement | null>; onClose: () => void; onError: (message: string | undefined) => void }) {
  const api = useApi();
  const dates = useDates();
  const { ci: lastCi, lastPollAt } = session.babysit ?? {};
  const ciError = ciErrorOf(lastCi);
  const { status: ci, checks = [] } = readCiOf(lastCi) ?? {};
  const heading = ciError !== undefined ? "Couldn't read the checks" : ci ? CI_HEADINGS[ci] : checks.length ? "Some checks didn't run" : 'No CI checks';
  const empty = session.babysitOff ? "Loom isn't watching this Merge request, so it can't say how its CI is going." : "Loom hasn't seen any checks on this Merge request.";
  const open = (url: string) => attempt(onError, () => api.invoke('links.open', { url }));
  return (
    <Popover anchor={anchor} role="dialog" label="CI checks" className="ci-checks" onClose={onClose}>
      <h4 tabIndex={-1} data-autofocus>
        {heading}
      </h4>
      {ciError !== undefined ? <ErrorText text={ciError} /> : <p className="muted">{checks.length ? checksSummary(checks) : empty}</p>}
      {checks.length > 0 && (
        <ul>
          {checks.map((check, at) => (
            <li key={at}>
              {CHECK_STATES[check.state].icon}
              <span className="name tech">{check.name}</span>
              <span className="muted">{CHECK_STATES[check.state].label}</span>
              {check.url && (
                <button type="button" className="link" onClick={() => open(check.url!)}>
                  Details
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {lastPollAt !== undefined && <p className="muted checked">{`Checked ${dates.time(lastPollAt)}`}</p>}
    </Popover>
  );
}
