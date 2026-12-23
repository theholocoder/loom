import { CircleAlert, CircleCheck, CircleDot, CircleX, GitBranch, GitPullRequest, LoaderCircle, Pencil, Pin, type LucideIcon } from 'lucide-react';
import { mergeRequestRef, readCiOf, type BabysitCi, type Project, type Session } from '../shared/api';
import { branchSaysMore } from '../shared/branches';
import { archivePhase, ArchiveStepLine, ProjectRemoved, WorktreeMissing } from './Archive';
import { copyable } from './ContextMenu';
import { useDates } from './dates';
import { FullAccessMark } from './FullAccessMark';
import { ProjectAvatar } from './ProjectAvatar';
import { isBlocked, SessionReason } from './SessionReason';
import { settingUp, spins, statusOf } from './Sessions';
import { isSnoozed } from './Snooze';
import { UnreadDot } from './UnreadDot';

export function sessionCardClass(session: Session): string {
  const archive = archivePhase(session);
  return ['item', 'B-item', session.unread && 'unread', !archive && isBlocked(session) && `blocked blocked-${session.waitingReason}`, settingUp(session) === 'running' && 'setting-up', archive && `archive-${archive}`]
    .filter(Boolean)
    .join(' ');
}

export function showsReason(session: Session): boolean {
  return session.status === 'waiting' && !session.archiving && !settingUp(session);
}

export function branchLeftOut(session: Session, project: Project): string | undefined {
  const { branch, archiving, status, workingCopy } = session;
  if (!branch || archiving || status !== 'waiting' || workingCopy.kind === 'checkout' || branchSaysMore(branch, session, project.branchPrefix)) return undefined;
  return branch;
}

export interface SessionCardContentProps {
  session: Session;
  project: Project;
  projectRemoved: boolean;
  now: number;
  drafted: boolean;
  nested?: boolean;
  withProjectAndBranch?: boolean;
}

export function SessionCardContent({ session, project, projectRemoved, now, drafted, nested = false, withProjectAndBranch = false }: SessionCardContentProps) {
  const { issue, mergeRequest, branch, archiving } = session;
  const setup = settingUp(session);
  const reasonShown = showsReason(session);
  const mergeRequestNumber = mergeRequest && mergeRequestRef(project.forge.kind, mergeRequest.number);
  const hiddenBranch = branchLeftOut(session, project);
  const branchInRow = !withProjectAndBranch && !hiddenBranch && branch;
  return (
    <>
      {!nested && (
        <span className="av-badged" title={project.name}>
          <ProjectAvatar project={project} size={26} />
          {!reasonShown && (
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
          (withProjectAndBranch || !archiving.error) && (
            <div className="l2">
              <ArchiveStepLine progress={archiving} />
            </div>
          )
        ) : (
          (reasonShown || projectRemoved || issue || mergeRequest || branchInRow || hiddenBranch || setup) && (
            <div className="l2" {...copyable('branch name', hiddenBranch)}>
              {reasonShown && <SessionReason session={session} withIcon={!nested} />}
              {projectRemoved && <ProjectRemoved />}
              {setup ? (
                <span className={setup === 'failed' ? 'st-setup-failed' : undefined}>{setup === 'failed' ? "Couldn't start" : 'Setting up…'}</span>
              ) : (
                <>
                  {issue && <Ref title="Issue" icon={CircleDot} text={`#${issue.number}`} />}
                  {mergeRequestNumber && <MergeRequestRef session={session} text={mergeRequestNumber} />}
                  {branchInRow && <BranchRef branch={branchInRow} />}
                </>
              )}
            </div>
          )
        )}
        {withProjectAndBranch && (
          <div className="l2">
            <span className="card-project ellipsis">{project.name}</span>
            {branch && <BranchRef branch={branch} />}
          </div>
        )}
      </div>
    </>
  );
}

function BranchRef({ branch }: { branch: string }) {
  return <Ref title="Branch" icon={GitBranch} text={branch} copy={copyable('branch name', branch)} branch />;
}

export function cardStatusOf(session: Session): { label: string; icon: LucideIcon; className: string; spinning: boolean } {
  const archive = archivePhase(session);
  if (archive === 'failed') return { label: "Couldn't archive", icon: CircleAlert, className: 'st-failed', spinning: false };
  if (archive) return { label: 'Archiving', icon: LoaderCircle, className: 'st-archived', spinning: true };
  return { ...statusOf(session), spinning: spins(session) };
}

export function CardStatus({ session }: { session: Session }) {
  const { label, icon: Icon, className, spinning } = cardStatusOf(session);
  const icon = <Icon className="sm" />;
  return (
    <span className={className} title={label} role="img" aria-label={label}>
      {spinning ? <span className="spin">{icon}</span> : icon}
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

const MINUTE = 60_000;

function elapsed(ms: number): string {
  if (ms < MINUTE) return '<1m';
  const minutes = Math.floor(ms / MINUTE);
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export function DraftMark() {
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
