import { CircleDot, FileDiff, GitPullRequest, Globe, Sparkles, SquareTerminal, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { usesGit, type Project, type Session, type TerminalInfo } from '../shared/api';
import { areaOf, PANEL_SPECS, terminalOf, type PanelId, type PanelKind, type PanelKindSpec } from '../shared/panels';
import { BrowserPanel } from './BrowserPanel';
import { ChangesView } from './Changes';
import { IssuePanel } from './IssuePanel';
import { useTopic } from './api';
import { NestedSessionsIcon, nestedSessions } from './NestedSessions';
import { NestedSessionsPanel } from './NestedSessionsPanel';
import { countText } from '../shared/counted';
import { mergeRequestCanReview, MergeRequestPanel } from './MergeRequestPanel';
import { runsHere } from './machines';
import { SkillsPanel } from './SkillsPanel';
import { useSessionPanels, type PanelState } from './panel-context';
import type { PanelsControl } from './Panels';
import { TerminalView } from './TerminalView';

export interface PanelBadge {
  text: string;
  description: string;
}

export interface PanelProps {
  panel: PanelId;
  session: Session;
  project: Project | undefined;
  terminals: TerminalInfo[] | undefined;
  control: PanelsControl;
  onError: (message: string | undefined) => void;
}

export interface PanelOffering {
  nestedSessionsOn: boolean;
  browserOn: boolean;
  sessions: Session[] | undefined;
  projects: Project[] | undefined;
}

export function usePanelOffering(): PanelOffering {
  const settings = useTopic('settings');
  return { nestedSessionsOn: settings?.nestedSessions ?? false, browserOn: settings?.browser ?? false, sessions: useTopic('sessions'), projects: useTopic('projects') };
}

export interface PanelKindView extends PanelKindSpec {
  label: string;
  icon: LucideIcon;
  badge?: (session: Session) => PanelBadge | undefined;
  reviewable?: boolean;
  canReview?: (state: PanelState) => boolean;
  offered?: (session: Session, offering: PanelOffering) => boolean;
  render(props: PanelProps): ReactNode;
}

export function canRunTerminals(session: Session): boolean {
  return session.status !== 'archived' && !session.worktreeMissing;
}

export const PANELS: Record<PanelKind, PanelKindView> = {
  sessions: {
    ...PANEL_SPECS.sessions,
    label: 'Nested sessions',
    icon: NestedSessionsIcon,
    offered: (session, { nestedSessionsOn, sessions }) => nestedSessionsOn || nestedSessions(session, sessions).length > 0,
    render: (props) => <SessionsPanel {...props} />,
  },
  changes: {
    ...PANEL_SPECS.changes,
    label: 'Changes',
    icon: FileDiff,
    reviewable: true,
    offered: (session, { projects }) => usesGit(session, projects?.find((p) => p.id === session.projectId)),
    badge: ({ diffStat }) => (diffStat?.files ? { text: String(diffStat.files), description: `${diffStat.files} ${diffStat.files === 1 ? 'file' : 'files'} changed` } : undefined),
    render: (props) => <Changes {...props} />,
  },
  'merge-request': {
    ...PANEL_SPECS['merge-request'],
    label: 'Merge request',
    icon: GitPullRequest,
    reviewable: true,
    canReview: mergeRequestCanReview,
    offered: (session) => !!session.mergeRequest,
    badge: ({ babysit }) => {
      const reviews = babysit?.reviews?.reviews;
      if (!reviews) return undefined;
      return { text: String(reviews), description: `${countText(reviews, 'review')}${babysit.reviews!.changesRequested ? ', changes requested' : ''}` };
    },
    render: (props) => <MergeRequest {...props} />,
  },
  issue: {
    ...PANEL_SPECS.issue,
    label: 'Issue',
    icon: CircleDot,
    offered: (session) => !!session.issue,
    render: ({ session, project, control, onError }) => <IssuePanel session={session} project={project} onUnlinked={() => control.close('issue')} onError={onError} />,
  },
  skills: {
    ...PANEL_SPECS.skills,
    label: 'Skills',
    icon: Sparkles,
    render: (props) => <Skills {...props} />,
  },
  browser: {
    ...PANEL_SPECS.browser,
    label: 'Browser',
    icon: Globe,
    offered: (session, { browserOn }) => browserOn && runsHere(session) && session.status !== 'archived',
    render: ({ session }) => <BrowserPanel key={session.id} session={session} />,
  },
  terminal: {
    ...PANEL_SPECS.terminal,
    label: 'Terminal',
    icon: SquareTerminal,
    offered: (session) => canRunTerminals(session),
    render: ({ panel, terminals, control }) => {
      const terminal = terminals?.find((t) => t.id === terminalOf(panel));
      return terminal && <TerminalView key={terminal.id} terminal={terminal} focusPending={control.focus === panel} onFocused={control.onFocused} />;
    },
  },
};

function SessionsPanel({ session, project }: PanelProps) {
  const { openSession } = useSessionPanels();
  return <NestedSessionsPanel parent={session} project={project} onOpen={openSession} />;
}

function Skills({ session }: PanelProps) {
  const { showInConversation } = useSessionPanels();
  return <SkillsPanel session={session} onShow={showInConversation} />;
}

function Changes({ session }: PanelProps) {
  const { diffComments, reviewNotes } = useSessionPanels();
  return <ChangesView session={session} comments={diffComments} reviews={reviewNotes} />;
}

function MergeRequest({ panel, session, project, control, onError }: PanelProps) {
  const { diffComments, reviewNotes } = useSessionPanels();
  return (
    <MergeRequestPanel
      session={session}
      project={project}
      comments={session.status === 'archived' || session.worktreeMissing ? undefined : diffComments}
      reviewNotes={reviewNotes}
      onReview={control.review === panel || areaOf(control.state, panel) === 'dock' ? undefined : () => control.toggleReview(panel)}
      onLeftDiff={() => {
        if (control.review === 'merge-request') control.leaveReview();
      }}
      onError={onError}
    />
  );
}
