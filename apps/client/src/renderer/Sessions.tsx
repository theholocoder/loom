import { AlarmClock, AlarmClockOff, Archive, Bot, Check, CirclePause, Dot, GitBranch, GitPullRequest, ListPlus, LoaderCircle, MessageSquareQuote, Navigation, OctagonX, Paperclip, Pencil, Play, RotateCw, SendHorizontal, ShieldCheck, ShieldOff, Square, SquareTerminal, TriangleAlert, X, type LucideIcon } from 'lucide-react';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { APPROVAL_MODES, type ErrorSource, startsSubagent, subagentOfCall, awaitsWorktree, usesGit, branchToOffer, setupFailed, type SetupStep, mergeRequestRef, canRunUserCommands, stopsBackgroundCommands, type ApprovalMode, type Branches, type Commands, type ExistingBranch, type ForgeKind, type Issue, hasNothingToSend, type NewAttachment, type Project, type QueuedMessage, type Session, type SessionAskItem, type TranscriptItem, type WaitingReason, type WorkingCopyChoice } from '../shared/api';
import type { PickedElement } from '../shared/browser';
import { DelegationFilterBar, nestedSessions, NeedsYouTurn, NotificationsPaused, QuietLog, SessionAskCard, ShowInConversation, type DelegationFilter } from './NestedSessions';
import { delegationParts, needsYouOf, type DelegationPart } from './delegation-log';
import { WAITING } from './status-looks';
import { goingOn, awaitedLimitReset, inRunOrAsking, lastOfConversation } from '../shared/going-on';
import { branchName, branchNameProblem, issueBranch, namedByModel, suggestBranch } from '../shared/branches';
import { splitDetails } from '../shared/errors';
import { panelsIn } from '../shared/panels';
import { withElementsFolded } from '../shared/picked-elements';
import { replyExcerpt, replyPrompt } from '../shared/quotes';
import { ErrorText } from './ErrorText';
import { machineOf, machineOfName, THIS_MACHINE, type MachineNumber } from '../shared/machine-ids';
import { useApi, useTopic } from './api';
import { inSentence, runsHere, useMachineRunning, useUsableMachines } from './machines';
import { agentPicksThere, branchPicksThere, carriedTo, type AgentPicks, type BranchPicks, type CarriedPicks, type ExistingPick } from './carried-picks';
import { cloneOn, CloneRows, useCloneSetup, type ClonePick, type Ticks } from './CloneSetup';
import { MachinePicker } from './MachinePicker';
import type { StartedClone } from './Clones';
import { useSessionPlaces, type StartingPlace } from './session-places';
import type { CloneElsewhere } from '../shared/clones';
import { groupIdOf, onePerGroup, useShownProjects, type ShownProject } from './shown-projects';
import { useDates } from './dates';
import { SearchPicker, type Loaded, type PickerOption } from './SearchPicker';
import { IssuePicker } from './IssuePicker';
import type { DiffComments } from './Changes';
import type { ReviewNotes } from './ReviewNotes';
import { SessionHeader, type HeaderPopover } from './SessionHeader';
import { PanelArea, PanelDropStrips, usePanels } from './Panels';
import { canRunTerminals } from './panel-kinds';
import { SessionPanelProvider, useSessionPanelStore, type PanelRequests } from './panel-context';
import { Popover, Select, type SelectOption } from './Popover';
import { ProjectSelect } from './ProjectPicker';
import { AddProjectLabel, useAddProjectThenPick } from './AddProject';
import { Switch } from './Switch';
import { codeRightClicked } from './Markdown';
import { AutoArchivedCard, useArchive, useRemovedProject } from './Archive';
import { useReopen } from './Reopen';
import { useToast } from './Toast';
import { useSideShown } from './WindowLayout';
import { useDelete } from './Delete';
import { QuestionHead, QuestionCard, TrustCard, useDropSettledQuestions, useQuestionPanel } from './Questions';
import { ApprovalCard } from './Approvals';
import { ENDED, FeedbackCard, FeedbackInfoCard, MergeRequestEndedCard } from './FeedbackCards';
import { CompactionDivider } from './Compaction';
import { PageCard } from './PageCard';
import { PlanCard, ToolCard, ToolRunCard, withRuns, type ToolRun } from './WorkCards';
import { FullAccessMark } from './FullAccessMark';
import { WorkingLine } from './WorkingLine';
import { AgentMessage, TurnWorkFold, UserCommandsCount, UserMessage } from './Messages';
import { UserCommandCard, type UserCommandActions } from './UserCommandCard';
import { endedRunOf, foldWork, turnParts, turnsOf, type Said, type TurnPart, type TurnWork } from './turns';
import { ConversationOutline } from './ConversationOutline';
import { useConversationTail } from './conversation-tail';
import { promptedTurns } from './outline';
import { AgentOptions } from './AgentOptions';
import { agentAmong, readyAgentsOf, useAgentsOff, useSmartNamesOn } from './agents';
import { primaryAgentOf, useAgentCommands, useCheckoutModels, useCheckoutPrimaryAgents, useSessionModels, useSessionPrimaryAgents } from './checkout';
import { isSnoozed } from './Snooze';
import { withDays } from './MessageTimes';
import { useConversationFoot } from './conversation-foot';
import { useNow } from './now';
import { ContextGauge, effortsOf, effortTaken, listedModels, ModelGoneNote, ModelMarker } from './ModelPicker';
import { CommentNoteForm, Composer, joinedFiles, type SentDraft } from './Composer';
import { SubagentCard, SubagentTrail, SubagentView, type SubagentAsk } from './Subagents';
import { withNote, type PendingComment } from './diff-comments';
import { useMarkUnread, useSessionMenu } from './SessionMenu';
import { isFreeEscape, isSessionCovered } from './escape';
import { isFocusLost } from './modal-focus';
import { addToContextMenu, selectedText } from './ContextMenu';
import { SESSION_DRAFT, ANSWERED_STEP, sessionDraft, useDraft, useDraftKeeper, useDraftPart, useKeptState, useOwnersHolding } from './drafts';
import { ErrorAlert } from './action';
import { ForkedDivider, forkOriginOf, useSentFiles, type ForkOrigin, type MessageFork } from './Fork';
import { forkableLength, forkedLength, type ForkableItem } from '../shared/fork';

const NEW_SESSION_DRAFT = 'new-session';
const SETUP_DRAFT = 'setup:';
const setupDraft = (id: number) => `${SETUP_DRAFT}${id}`;
const cloneDraft = (id: string) => `clone:${id}`;
const idOfDraft = (prefix: string, owner: string) => (owner.startsWith(prefix) ? Number(owner.slice(prefix.length)) : undefined);

type DraftParts = ReadonlyMap<string, unknown>;
const draftText = (parts: DraftParts | undefined) => (parts?.get('text') as string | undefined) ?? '';
const draftFiles = (parts: DraftParts | undefined) => (parts?.get('files') as SentDraft['files'] | undefined) ?? [];
const draftChoices = (parts: DraftParts | undefined) => parts?.get('choices') as NewSessionChoices | undefined;
const draftProject = (parts: DraftParts | undefined) => parts?.get('project') as ShownProject | undefined;

function holdsPrompt(parts: DraftParts): boolean {
  const textAnswersQuestion = parts.get(ANSWERED_STEP) !== undefined;
  return (draftText(parts).trim() !== '' && !textAnswersQuestion) || draftFiles(parts).length > 0;
}

function isUntouched(parts: DraftParts): boolean {
  return parts.get('prefilled') === draftText(parts) && draftFiles(parts).length === 0;
}

export interface NewSessionDraft {
  text: string;
  files: string[];
  projectId: number | undefined;
}

export function NewSessionDraftEntry({ render }: { render: (draft: NewSessionDraft) => ReactNode }) {
  const parts = useDraft(NEW_SESSION_DRAFT);
  if (!parts || !holdsPrompt(parts)) return null;
  return render({ text: draftText(parts), files: draftFiles(parts).map((file) => file.name), projectId: draftChoices(parts)?.projectId });
}

export function useNewSessionDraft(): { held: () => { choices?: NewSessionChoices } | undefined; take: () => DraftParts | undefined; putBack: (parts: DraftParts) => void; fill: (text: string, choices: NewSessionChoices) => void } {
  const drafts = useDraftKeeper();
  return {
    held: () => {
      const parts = drafts.get(NEW_SESSION_DRAFT);
      return parts && holdsPrompt(parts) && !isUntouched(parts) ? { choices: draftChoices(parts) } : undefined;
    },
    take: () => drafts.take(NEW_SESSION_DRAFT),
    putBack: (parts) => drafts.keep(NEW_SESSION_DRAFT, Object.fromEntries(parts)),
    fill: (text, choices) => drafts.keep(NEW_SESSION_DRAFT, { text, caret: text.length, files: [], choices, prefilled: text }),
  };
}

export function useForkDraft(): (fork: MessageFork) => Promise<{ restore: NewSessionRestore; fill: () => void }> {
  const drafts = useDraftKeeper();
  const sentFiles = useSentFiles();
  return async (fork) => {
    const { session, item } = fork;
    const { files, error } = item.kind === 'user' ? await sentFiles(session.id, item.attachments ?? []) : { files: [], error: undefined };
    const text = item.kind === 'user' ? item.text : '';
    const choices: NewSessionChoices = {
      projectId: session.projectId,
      fork: forkOriginOf(fork),
      agent: session.agent,
      model: session.model ?? session.agentConfig?.model,
      effort: session.effort ?? session.agentConfig?.effort,
      ...(session.primaryAgent && { primaryAgent: { agent: session.agent, id: session.primaryAgent } }),
      ...(session.issue && { issue: { ...session.issue, title: session.title.replace(/^#\d+\s+/, ''), body: '' } }),
    };
    return { restore: { choices, error }, fill: () => drafts.keep(NEW_SESSION_DRAFT, { text, caret: text.length, files, choices }) };
  };
}

export function useDraftedSessionIds(): ReadonlySet<number> {
  const owners = useOwnersHolding(holdsPrompt);
  return useMemo(() => new Set([...owners].map((owner) => idOfDraft(SESSION_DRAFT, owner)).filter((id) => id !== undefined)), [owners]);
}

export function settingUp(session: Session): 'running' | 'failed' | undefined {
  if (!session.setup) return undefined;
  return setupFailed(session.setup) ? 'failed' : 'running';
}

export function statusOf(session: Session): { label: string; icon: LucideIcon; className: string } {
  const setup = settingUp(session);
  if (setup === 'failed') return { label: "Couldn't start", icon: OctagonX, className: 'st-setup-failed' };
  if (setup === 'running') return { label: 'Setting up', icon: LoaderCircle, className: 'st-working' };
  if (session.status === 'working') return { label: 'Working', icon: LoaderCircle, className: 'st-working' };
  if (session.status === 'archived') return { label: 'Archived', icon: Archive, className: 'st-archived' };
  const reason = session.waitingReason ?? 'finished';
  const className = `st-waiting-${reason}`;
  if (reason !== 'unsaved-work') return { ...WAITING[reason], className };
  const { label, icon } = ENDED[session.mergeRequestState === 'closed' ? 'closed' : 'merged'];
  return { label: `${label} with unsaved work`, icon, className };
}

export function StatusIcon({ session }: { session: Session }) {
  return <StatusMark {...statusOf(session)} spinning={spins(session)} />;
}

export interface StatusLook {
  label: string;
  icon: LucideIcon;
  className: string;
  spinning: boolean;
}

export function StatusMark({ label, icon: Icon, className, spinning }: StatusLook) {
  const icon = <Icon className="sm" />;
  return (
    <span className={className} title={label} role="img" aria-label={label}>
      {spinning ? <span className="spin">{icon}</span> : icon}
    </span>
  );
}

export function useSetupDraftsCleanup(sessions: Session[]): void {
  const drafts = useDraftKeeper();
  useEffect(() => {
    for (const owner of drafts.owners()) {
      const id = idOfDraft(SETUP_DRAFT, owner);
      const session = id === undefined ? undefined : sessions.find((listed) => listed.id === id);
      if (session && !session.setup) drafts.take(owner);
    }
  }, [sessions]);
}

export function spins(session: Session): boolean {
  return session.status === 'working' && settingUp(session) !== 'failed';
}

type FormWorkingCopy = WorkingCopyChoice | 'copy';

export interface NewSessionChoices extends BranchPicks, AgentPicks {
  projectId: number;
  fork?: ForkOrigin;
  workingCopy?: FormWorkingCopy;
  branch?: string;
  issue?: Issue;
  agent?: string;
  modelAgent?: string;
  approvalMode?: ApprovalMode;
  carried?: CarriedPicks;
  insteadOf?: StartingPlace['insteadOf'];
  clone?: ClonePick;
  ticks?: Ticks;
}

export function useCloneDrafts(): { started: (clone: StartedClone) => void; takeBack: (clone: CloneElsewhere) => { projectId: number; restore: NewSessionRestore }; discard: (clone: CloneElsewhere) => void } {
  const drafts = useDraftKeeper();
  const choicesFor = (clone: CloneElsewhere, parts: DraftParts | undefined, clonedAs: number | undefined): NewSessionChoices => {
    const kept: NewSessionChoices = draftChoices(parts) ?? { projectId: clone.projectId, clone: { environmentId: clone.environmentId, path: clone.path } };
    return clonedAs === undefined ? kept : { ...kept, projectId: clonedAs, clone: undefined, carried: carriedTo(clonedAs) };
  };
  return {
    started: (clone) => {
      const parts = drafts.take(cloneDraft(clone.id));
      drafts.keep(setupDraft(clone.sessionId), { text: draftText(parts) || clone.prompt, files: draftFiles(parts), choices: choicesFor(clone, parts, clone.clonedAs) });
    },
    takeBack: (clone) => {
      const parts = drafts.take(cloneDraft(clone.id));
      const choices = choicesFor(clone, parts, clone.state === 'failed' ? clone.clonedAs : undefined);
      const text = draftText(parts) || clone.prompt;
      drafts.keep(NEW_SESSION_DRAFT, { text, caret: text.length, files: draftFiles(parts), choices });
      return { projectId: choices.projectId, restore: { choices, ...(clone.state === 'failed' && { error: clone.error }) } };
    },
    discard: (clone) => void drafts.take(cloneDraft(clone.id)),
  };
}

function choicesOf(session: Session): NewSessionChoices {
  const { projectId, workingCopy, agent, model, effort, primaryAgent, fullAccess } = session;
  return { projectId, workingCopy: workingCopy.kind, agent, model, effort, ...(primaryAgent && { primaryAgent: { agent, id: primaryAgent } }), approvalMode: fullAccess ? 'full' : 'supervised' };
}

export interface NewSessionRestore {
  choices?: NewSessionChoices;
  error?: string;
}

export type NewSessionWorkingCopy = { workingCopy: 'checkout' } | { workingCopy: 'existing'; existing: ExistingPick };

function existingOptions(branches: Branches): PickerOption<ExistingPick>[] {
  return [
    ...branches.worktrees.map((worktree) => ({ ...existingKey({ worktree }), value: { worktree } })),
    ...branches.existing.map((branch) => ({ ...existingKey({ branch }), detail: 'new worktree', value: { branch } })),
  ];
}

function whereBranchIs(pick: ExistingPick | undefined, branches: Branches | undefined): ExistingPick | 'checkout' | undefined {
  if (!pick || 'worktree' in pick || !branches) return pick;
  const { name, remote } = pick.branch;
  if (branches.checkoutBranch === name) return 'checkout';
  const worktree = branches.worktrees.find((listed) => listed.branch === name);
  if (worktree) return { worktree };
  if (remote && branches.bases.some((listed) => listed.remote && listed.name === name)) return pick;
  const branch = branches.existing.find((listed) => listed.name === name);
  return branch ? { branch } : pick;
}

function existingKey(pick: ExistingPick): { key: string; label: string } {
  return 'worktree' in pick
    ? { key: `worktree:${pick.worktree.path}`, label: pick.worktree.branch ?? 'detached HEAD' }
    : { key: `branch:${pick.branch.remote}:${pick.branch.name}`, label: branchName(pick.branch) };
}

function baseKey(branch: ExistingBranch): { key: string; label: string } {
  return { key: `${branch.remote}:${branch.name}`, label: branchName(branch) };
}

function workingCopyParams(
  choice: FormWorkingCopy,
  { existing, branch, base }: { existing?: ExistingPick; branch?: string; base?: ExistingBranch },
): Pick<Commands['sessions.create']['params'], 'workingCopy' | 'branch' | 'base' | 'existing' | 'copyOf'> {
  switch (choice) {
    case 'checkout':
      return { workingCopy: 'checkout' };
    case 'existing':
      return { workingCopy: 'worktree', ...(existing && { existing: 'worktree' in existing ? { worktree: existing.worktree.path } : { branch: existing.branch } }) };
    case 'copy':
      return { workingCopy: 'worktree', ...(existing && 'worktree' in existing && { copyOf: existing.worktree.path }), ...(branch?.trim() && { branch }) };
    case 'worktree':
      return { workingCopy: 'worktree', ...(branch?.trim() && { branch }), ...(base !== undefined && { base }) };
  }
}

function filesRef(choice: FormWorkingCopy, { existing, base }: { existing?: ExistingPick; base?: ExistingBranch }): { ref?: string } {
  if (choice === 'worktree' && base) return { ref: branchName(base) };
  if (choice === 'existing' && existing && 'branch' in existing) return { ref: branchName(existing.branch) };
  if ((choice === 'existing' || choice === 'copy') && existing && 'worktree' in existing && existing.worktree.branch) return { ref: existing.worktree.branch };
  return {};
}

export function NewSession({
  initialProjectId,
  onItsMachine = false,
  pickIssue,
  initialWorkingCopy,
  restore,
  revisits = 0,
  onStarted,
  onCloning,
  onLeave,
  onDiscard,
}: {
  initialProjectId?: number;
  onItsMachine?: boolean;
  pickIssue?: boolean;
  initialWorkingCopy?: NewSessionWorkingCopy;
  restore?: NewSessionRestore;
  revisits?: number;
  onStarted: (session: Session) => void;
  onCloning: (id: string) => void;
  onLeave: () => void;
  onDiscard: () => void;
}) {
  const api = useApi();
  const projects = useShownProjects() ?? [];
  const drafts = useDraftKeeper();
  const linkedMachines = useUsableMachines();
  const hasLinkedMachines = linkedMachines.length > 0;
  const [restored] = useState(() => restore?.choices ?? leftOff(drafts.get(NEW_SESSION_DRAFT), projects, hasLinkedMachines));
  const places = useSessionPlaces();
  const forIssue = !!pickIssue || !!restore?.choices?.issue;
  const continuesDraft = !!restored && !restore?.choices;
  const [opened] = useState((): Partial<StartingPlace> => {
    const wanted = restored?.projectId ?? initialProjectId;
    const from = projects.find((p) => p.id === wanted) ?? (wanted === undefined ? projects[0] : undefined);
    if (!from || onItsMachine) return {};
    if (continuesDraft) return (pickIssue && !restored.fork && places.toReadIssues(from)) || {};
    return places.startFrom(from, { forIssue });
  });
  const [projectId, setProjectId] = useState(opened.project?.id ?? restored?.projectId ?? initialProjectId);
  const [insteadOf, setInsteadOf] = useState(opened.insteadOf ?? (continuesDraft ? restored.insteadOf : undefined));
  const [carried, setCarried] = useState(continuesDraft && opened.project ? carriedTo(opened.project.id) : restored?.carried);
  const found = projects.find((p) => p.id === projectId);
  const lastPicked = draftProject(useDraft(NEW_SESSION_DRAFT));
  const hidden = !found && lastPicked?.id === projectId && isHidden(lastPicked, projects, hasLinkedMachines) ? lastPicked : undefined;
  const chosen = found ?? hidden ?? (projects[0] && places.startFrom(projects[0]).project);
  if (chosen && chosen.id !== projectId) setProjectId(chosen.id);
  const fork = restored?.fork;
  const [clonePick, setClonePick] = useState<ClonePick | undefined>(restored?.clone);
  const [ticks, setTicks] = useState<Ticks>(restored?.ticks ?? {});
  const clonedMeanwhile = chosen && clonePick ? places.on(chosen, machineOfName(clonePick.environmentId)) : undefined;
  if (clonedMeanwhile) {
    setClonePick(undefined);
    setProjectId(clonedMeanwhile.id);
    setCarried(carriedTo(clonedMeanwhile.id));
  }
  const clone = clonedMeanwhile ? undefined : clonePick;
  const machine = useMachineRunning(chosen?.id ?? THIS_MACHINE);
  const machineChosen = clone ? machineOfName(clone.environmentId) : machineOf(chosen?.id ?? THIS_MACHINE);
  const whyNoClone = chosen && clone && places.whyNotClone(chosen, machineChosen);
  const cloneSetup = useCloneSetup(chosen, clone, ticks, whyNoClone === undefined);
  const unreachable = !!hidden || !!machine?.reconnecting || whyNoClone !== undefined;
  const readId = clone ? undefined : chosen?.id;
  const environmentId = clone?.environmentId ?? chosen?.checkout.environmentId;
  const [pickedWorkingCopy, setPickedWorkingCopy] = useState<FormWorkingCopy | undefined>(restored?.workingCopy ?? initialWorkingCopy?.workingCopy);
  const [basePick, setPickedBase] = useState<ExistingBranch | undefined>(restored?.base);
  const [existingPick, setExistingPick] = useState<ExistingPick | undefined>(restored ? restored.existing : initialWorkingCopy?.workingCopy === 'existing' ? initialWorkingCopy.existing : undefined);
  const noGit = !!chosen?.checkout.noGit;
  const { listed, refresh, refreshing } = useBranches(readId, noGit);
  const branches = listed && 'value' in listed ? listed.value : undefined;
  const unlisted = listed && 'error' in listed ? listed : undefined;
  const moved = carried !== undefined && carried.to === chosen?.id;
  const setExisting = (pick: ExistingPick | undefined) => {
    setExistingPick(pick);
    setCarried(carried && { ...carried, withExisting: false });
  };
  const branchPicks = { base: basePick, existing: existingPick };
  const branchesCarried = moved ? branchPicksThere(branchPicks, listed) : { kept: branchPicks, checking: false };
  const pickedBase = branchesCarried.kept.base;
  const pickedExisting = carried?.withExisting ? branchesCarried.kept.existing : existingPick;
  const forkedIn = fork && forkPlace(fork, branches);
  const pickedPlace = whereBranchIs(pickedExisting, branches);
  const pickedInCheckout = pickedWorkingCopy === 'existing' && pickedPlace === 'checkout';
  const existing = forkedIn === 'worktree' ? { worktree: fork!.worktree! } : pickedPlace === 'checkout' ? undefined : pickedPlace;
  const offersExisting = !clone && (!branches || !!existing || existingOptions(branches).length > 0);
  const offersWorktrees = !noGit && (!!clone || !branches || branches.bases.length > 0 || offersExisting);
  const workingCopyInProject = (): WorkingCopyChoice => {
    const wanted = !offersWorktrees || pickedInCheckout ? 'checkout' : ((pickedWorkingCopy === 'copy' ? undefined : pickedWorkingCopy) ?? chosen?.defaultWorkingCopy ?? 'worktree');
    return wanted === 'existing' && !offersExisting ? 'worktree' : wanted;
  };
  const workingCopy: FormWorkingCopy = forkedIn === 'checkout' ? 'checkout' : forkedIn === 'worktree' ? (pickedWorkingCopy === 'copy' ? 'copy' : 'existing') : workingCopyInProject();
  const makesBranch = workingCopy === 'worktree' || workingCopy === 'copy';
  const needsWorktree = workingCopy === 'existing' && !existing;
  const locatingBranch = !listed && workingCopy === 'existing' && !!existing && 'branch' in existing && existing.branch.remote;
  const stale = workingCopy === 'checkout' || forkedIn ? undefined : branches?.fetchError;
  const base = pickedBase ?? branches?.defaultBase;
  const [draft, setDraft] = useState('');
  const [editedBranch, setEditedBranch] = useState<string | undefined>(restored?.branch);
  const [error, setError] = useState<string | undefined>(restore?.error);
  const [pickedIssue, setIssue] = useState<Issue | undefined>(restored?.issue);
  const issue = chosen?.forge.state === 'available' ? pickedIssue : undefined;
  const typedBranch = makesBranch ? editedBranch?.trim() : undefined;
  const branchProblem = typedBranch ? branchNameProblem(typedBranch) : undefined;
  const branchError = branchProblem && `"${typedBranch}" can't be a branch name: ${branchProblem}`;
  const branchErrorId = useId();
  const environments = useTopic('environments');
  const settings = useTopic('settings');
  const agentsOff = useAgentsOff(environmentId);
  const readyAgents = readyAgentsOf(environments, environmentId, agentsOff);
  const [pickedAgent, setPickedAgent] = useState<string | undefined>(restored?.agent);
  const [modelPick, setModel] = useState<string | undefined>(restored?.model);
  const [effortPick, setEffort] = useState<string | undefined>(restored?.effort);
  const [modelAgent, setModelAgent] = useState(restored?.modelAgent ?? restored?.agent);
  const [primaryAgentPick, setPickedPrimaryAgent] = useState<AgentPicks['primaryAgent']>(restored?.primaryAgent);
  const agentOfPicks = modelPick !== undefined || effortPick !== undefined ? modelAgent : primaryAgentPick?.agent;
  const agent = agentAmong(readyAgents, agentOfPicks ?? pickedAgent, agentsOff.includes(chosen?.defaultAgent ?? '') ? undefined : chosen?.defaultAgent);
  const agentName = agent ?? 'the agent';
  const defaultPick = agent !== undefined && agent === chosen?.defaultAgent ? chosen.defaultModel : undefined;
  const models = useCheckoutModels(readId, agent);
  const forOtherAgent = !unreachable && modelAgent !== undefined && modelAgent !== agent;
  const primaryAgents = useCheckoutPrimaryAgents(readId, agent);
  const agentPicks: AgentPicks = { ...(!forOtherAgent && { model: modelPick, effort: effortPick }), primaryAgent: primaryAgentPick };
  const agentCarried = moved ? agentPicksThere(agentPicks, { agent, defaultModel: defaultPick?.model, models: models.listed, primaryAgents: primaryAgents.listed }) : { kept: agentPicks, checking: false };
  const { model: pickedModel, effort: pickedEffort, primaryAgent: pickedPrimaryAgent } = agentCarried.kept;
  const checkingPicks = !clone && (branchesCarried.checking || agentCarried.checking);
  const primaryAgent = pickedPrimaryAgent && pickedPrimaryAgent.agent === agent ? pickedPrimaryAgent.id : undefined;
  const model = pickedModel ?? defaultPick?.model;
  const defaultEffort = pickedModel === undefined ? defaultPick?.effort : undefined;
  const effort = pickedEffort ?? defaultEffort;
  const efforts = effortsOf(models.listed, model);
  const { commands, refresh: refreshCommands } = useAgentCommands(readId, undefined, agent);
  const approvalModeDefault = settings?.approvalModeDefault ?? 'supervised';
  const [pickedMode, setApprovalMode] = useState<ApprovalMode | undefined>(restored?.approvalMode);
  const approvalMode = pickedMode ?? approvalModeDefault;
  const smartNamesOn = useSmartNamesOn(environmentId);
  const namesBranch = namedByModel({ smartNamesOn, startedBySession: false, issue: !!issue }).branch;
  const suggested = !chosen || namesBranch ? '' : issue ? issueBranch(chosen.branchPrefix, issue) : draft.trim() ? suggestBranch(chosen.branchPrefix, draft) : '';
  const kept = useDraft(NEW_SESSION_DRAFT);
  const holdsDraft = !!kept && holdsPrompt(kept);
  const choices: NewSessionChoices | undefined = chosen && { projectId: chosen.id, fork, workingCopy: offersWorktrees && !pickedInCheckout && !clone ? workingCopy : pickedWorkingCopy, base: basePick, existing: existingPick, branch: editedBranch, issue: pickedIssue, agent: pickedAgent, model: modelPick, effort: effortPick, modelAgent, primaryAgent: primaryAgentPick, approvalMode: pickedMode, carried: moved ? carried : undefined, insteadOf, clone, ticks };
  const keptChoices = JSON.stringify(choices);
  useEffect(() => {
    if (choices) drafts.keepPart(NEW_SESSION_DRAFT, 'choices', choices);
  }, [keptChoices]);
  useEffect(() => {
    if (chosen) drafts.keepPart(NEW_SESSION_DRAFT, 'project', chosen);
  }, [chosen]);
  const escape = useRef<() => void>(undefined);
  escape.current = () => !draft.trim() && editedBranch === undefined && onLeave();
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isFreeEscape(event)) return;
      event.preventDefault();
      escape.current?.();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
  const [focusRequest, setFocusRequest] = useState(pickIssue ? 0 : 1);
  const chat = useRef<HTMLDivElement>(null);
  const foot = useConversationFoot(chat);
  const pickProject = (id: number) => {
    const picked = projects.find((p) => p.id === id);
    const place = picked ? places.startFrom(picked) : undefined;
    setProjectId(place?.project.id ?? id);
    setInsteadOf(place?.insteadOf);
    setClonePick(undefined);
    setTicks({});
    setCarried(undefined);
    setEditedBranch(undefined);
    setIssue(undefined);
    setPickedBase(undefined);
    setExistingPick(undefined);
    setModel(undefined);
    setEffort(undefined);
    setPickedPrimaryAgent(undefined);
    setError(undefined);
    setFocusRequest((n) => n + 1);
  };
  const pickMachine = (number: MachineNumber) => {
    const there = chosen && places.on(chosen, number);
    if (clone ? number === machineChosen : there?.id === chosen?.id) return;
    if (there && there.id !== chosen.id) {
      setProjectId(there.id);
      setCarried(carriedTo(there.id));
    }
    setClonePick(there ? undefined : cloneOn(number));
    setInsteadOf(undefined);
    setError(undefined);
    setFocusRequest((n) => n + 1);
  };
  const machineName = places.nameOf(machineChosen);
  const showsMachine = hasLinkedMachines || machineChosen !== THIS_MACHINE;
  const whyInstead = found && insteadOf && places.isHereOrLinked(insteadOf.machine) ? places.whyNot(found, insteadOf.machine, insteadOf.purpose) : undefined;
  const whyAway = whyNoClone ?? (chosen && !machine?.reconnecting ? places.whyNot(chosen, machineChosen) : undefined);
  const pickWorkingCopy = (choice: FormWorkingCopy) => {
    if (pickedPlace === 'checkout') setExisting(undefined);
    setPickedWorkingCopy(choice);
  };
  const addProject = useAddProjectThenPick((project) => pickProject(project.id));

  const startClone = async (prompt: string, attachments: NewAttachment[], sent: SentDraft) => {
    const { id } = await api.invoke('clones.start', {
      projectId: chosen!.id,
      ...cloneSetup.destination(),
      session: { ...workingCopyParams(workingCopy, { branch: editedBranch }), ...(issue && { issue }), agent, approvalMode, prompt, ...(attachments.length > 0 && { attachments }) },
    });
    drafts.keep(cloneDraft(id), { text: sent.text, files: sent.files, choices });
    onCloning(id);
    return true;
  };

  const start = async (prompt: string, attachments: NewAttachment[], sent: SentDraft) => {
    if (!chosen) return false;
    setError(undefined);
    const params = workingCopyParams(workingCopy, { existing, branch: editedBranch, base: pickedBase });
    try {
      if (clone) return await startClone(prompt, attachments, sent);
      const taken = effortTaken(models.listed, model, effort);
      const pick = { ...(model !== undefined && { model }), ...(taken !== undefined && { effort: taken }), ...(primaryAgent !== undefined && { primaryAgent }) };
      const session = await api.invoke('sessions.start', { projectId: chosen.id, ...params, ...(fork && { fork: { sessionId: fork.sessionId, itemId: fork.itemId } }), ...(issue ? { issue } : {}), agent, ...pick, approvalMode, prompt, ...(attachments.length ? { attachments } : {}) });
      places.remember(chosen);
      drafts.keep(setupDraft(session.id), { text: sent.text, files: sent.files, choices });
      onStarted(session);
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    }
  };

  return (
    <main className="main" aria-label="New Session">
      <div className="main-head">
        <h1>New Session</h1>
        <span className="grow" />
        <button type="button" title={holdsDraft ? 'Discard draft' : 'Cancel (Esc)'} onClick={onDiscard}>
          {holdsDraft ? 'Discard draft' : 'Cancel'}
        </button>
      </div>
      <div ref={foot.attach} className="chat setup-chat">
        {fork && <ConversationSoFar fork={fork} environmentRunning={environments?.find((e) => e.id === chosen?.checkout.environmentId)?.state === 'connected'} />}
        {projects.length === 0 && (
          <div className="empty">
            Add a Project before starting a Session.
            <button className="primary" type="button" onClick={addProject}>
              <AddProjectLabel />
            </button>
          </div>
        )}
      </div>
      {chosen && (
        <div className="new-session-foot">
          <div className="new-session-card">
            <section className="setup" aria-label="Session setup">
              {fork && (
                <>
                  <span className="setup-key">Forked from</span>
                  <div className="setup-value">
                    <b className="ellipsis">{fork.title}</b>
                  </div>
                </>
              )}
              <span className="setup-key">Project</span>
              <div className="setup-value">
                {fork ? <b>{chosen.name}</b> : <ProjectSelect projects={onePerGroup(projects)} selected={projects.find((p) => p.id === groupIdOf(chosen)) ?? chosen} onChange={pickProject} />}
              </div>
              {showsMachine && (
                <>
                  <span className="setup-key">Machine</span>
                  <div className="setup-value">{fork ? <b>{machineName}</b> : <MachinePicker machines={places.machinesFor(chosen)} picked={machineChosen} onPick={pickMachine} />}</div>
                </>
              )}
              {whyInstead && (
                <div className="setup-note muted" role="status">
                  {whyInstead} This Session starts on {inSentence(machineChosen, machineName)}.
                </div>
              )}
              {clone && <CloneRows pick={clone} ticks={ticks} setup={cloneSetup} machineName={machineName} inWorktree={workingCopy === 'worktree'} onChange={setClonePick} onTicks={setTicks} />}
              {!noGit && (
                <>
                  <span className="setup-key">Work in</span>
                  <div className="setup-value">
                    <span className="seg" role="radiogroup" aria-label="Work in">
                      {(forkedIn ? forkWorkingCopies(forkedIn, branches?.checkoutBranch) : workingCopyChoices(offersWorktrees, offersExisting, branches?.checkoutBranch)).map((choice) => (
                        <button key={choice.value} type="button" role="radio" title={choice.label} className={choice.value === workingCopy ? 'on' : undefined} aria-checked={choice.value === workingCopy} onClick={() => pickWorkingCopy(choice.value)}>
                          {choice.label}
                        </button>
                      ))}
                    </span>
                  </div>
                  <span className="setup-key">Branch</span>
                  <div className="setup-value branch-row">
                    {makesBranch ? (
                      <label className="pick" title={(editedBranch ?? suggested) || 'Branch'}>
                        <GitBranch className="sm" />
                        <input
                          className="branch tech"
                          aria-label="Branch"
                          placeholder={namesBranch ? 'Named from your prompt' : `${chosen.branchPrefix}/…`}
                          value={editedBranch ?? suggested}
                          aria-invalid={branchError ? true : undefined}
                          aria-describedby={branchError ? branchErrorId : undefined}
                          onChange={(event) => setEditedBranch(event.target.value)}
                        />
                      </label>
                    ) : workingCopy === 'checkout' ? (
                      <FixedBranch name={clone ? 'Default branch' : (branches?.checkoutBranch ?? 'Current branch')} />
                    ) : forkedIn ? (
                      <FixedBranch name={existingKey(existing!).label} />
                    ) : (
                      <SearchPicker
                        label="Existing branch"
                        placeholder="Pick a branch"
                        icon={<GitBranch className="sm" />}
                        noun="branches"
                        loading="Listing branches…"
                        options={branches ? { value: existingOptions(branches) } : unlisted}
                        selected={existing && existingKey(existing)}
                        onOpen={refresh}
                        onChange={setExisting}
                      />
                    )}
                    {makesBranch && <span className="muted">from</span>}
                    {workingCopy === 'copy' && <FixedBranch name={existingKey(existing!).label} />}
                    {workingCopy === 'worktree' && clone && <FixedBranch name="Default branch" />}
                    {workingCopy === 'worktree' && !clone && (
                      <SearchPicker
                        label="Branch from"
                        placeholder="Pick a branch"
                        noun="branches"
                        loading="Listing branches…"
                        options={branches ? { value: branches.bases.map((branch) => ({ ...baseKey(branch), value: branch })) } : unlisted}
                        selected={base === undefined ? undefined : baseKey(base)}
                        onOpen={refresh}
                        onChange={setPickedBase}
                      />
                    )}
                    {stale && <FetchWarning error={stale} retrying={refreshing} onRetry={refresh} onClosedUnder={() => setFocusRequest((n) => n + 1)} />}
                  </div>
                </>
              )}
              {clone && !unreachable && (
                <div className="setup-note muted" role="status">
                  Loom clones {chosen.name} on {inSentence(machineChosen, machineName)}{cloneSetup.source && 'value' in cloneSetup.source && ` from ${cloneSetup.source.value.url}`}, then sends your prompt. Its models and other branches can't be known before, so this Session starts with {agentName}'s default model.
                </div>
              )}
              {unreachable && (
                <div className="setup-note muted" role="status">
                  {machine?.reconnecting ? `Reconnecting to ${machine.name}…` : `${whyAway ?? 'This Project was removed.'}${fork ? '' : ' Pick another Project or machine.'}`}
                </div>
              )}
              {checkingPicks && (
                <div className="setup-note muted" role="status">
                  Checking what {inSentence(machineChosen, machineName)} has…
                </div>
              )}
              {locatingBranch && (
                <div className="setup-note muted" role="status">
                  Looking for the branch…
                </div>
              )}
              {branchError && (
                <div className="setup-note err" role="alert" id={branchErrorId}>
                  <ErrorText text={branchError} />
                </div>
              )}
              {chosen.forge.state !== 'unknown' && !noGit && (
                <>
                  <span className="setup-key">Issue</span>
                  <div className="setup-value issue-row">
                    <IssuePicker
                      project={chosen}
                      defaultOpen={pickIssue}
                      issue={issue}
                      onChange={(picked) => {
                        setIssue(picked);
                        setEditedBranch(undefined);
                        if (picked) setFocusRequest((n) => n + 1);
                      }}
                    />
                  </div>
                </>
              )}
            </section>
            <Composer
              agent={agentName}
              placeholder={needsWorktree ? 'Pick the branch to work on first.' : `Tell ${agentName} what to do…`}
              tips={!needsWorktree}
              focusRequest={focusRequest + revisits}
              onSend={start}
              onDraftChange={setDraft}
              draftKey={NEW_SESSION_DRAFT}
              loadFiles={clone ? undefined : () => api.invoke('projects.files', { id: chosen.id, ...filesRef(workingCopy, { existing, base }) })}
              loadSubagentTypes={clone ? undefined : (fresh) => api.invoke('projects.subagentTypes', { id: chosen.id, ...(agent !== undefined && { agent }), fresh })}
              commands={commands}
              refreshCommands={refreshCommands}
              canSendEmpty={!!issue && issue.url !== fork?.issueUrl}
              disabled={needsWorktree}
              held={!!branchError || locatingBranch || checkingPicks || unreachable || cloneSetup.held}
              remarks={<ErrorAlert error={error} />}
              agentPicker={
                readyAgents.length > 1 && agent !== undefined ? (
                  <Select
                    variant="compact"
                    label="Agent"
                    icon={<Bot className="sm" />}
                    value={agent}
                    options={readyAgents.map((name) => ({ value: name, label: name }))}
                    onChange={(picked) => {
                      setPickedAgent(picked);
                      setModel(undefined);
                      setEffort(undefined);
                      setPickedPrimaryAgent(undefined);
                    }}
                  />
                ) : undefined
              }
              tools={
                <>
                  {!clone && (
                    <AgentOptions
                      agent={agentName}
                      models={models.listed}
                      model={model}
                      efforts={efforts}
                      effort={effort}
                      primaryAgent={{ offered: primaryAgents.offered, current: primaryAgent, onPick: (id) => setPickedPrimaryAgent({ agent, id }), onDefault: () => setPickedPrimaryAgent(undefined) }}
                      onOpen={() => {
                        models.refresh();
                        primaryAgents.refresh();
                      }}
                      onModel={(picked) => {
                        setModel(picked);
                        setEffort(undefined);
                        setModelAgent(agent);
                      }}
                      onEffort={(picked) => {
                        setModel(pickedModel);
                        setEffort(picked);
                        setModelAgent(agent);
                      }}
                    />
                  )}
                  <Select<ApprovalMode>
                    variant="compact"
                    label="Approvals"
                    {...APPROVAL_MODE_LOOKS[approvalMode]}
                    value={approvalMode}
                    options={APPROVAL_CHOICES}
                    note="Can't be changed once the Session starts."
                    onChange={setApprovalMode}
                  />
                </>
              }
            />
          </div>
        </div>
      )}
    </main>
  );
}

const APPROVAL_MODE_LOOKS: Record<ApprovalMode, Pick<SelectOption<ApprovalMode>, 'icon' | 'className'>> = {
  supervised: { icon: <ShieldCheck className="sm" /> },
  full: { icon: <ShieldOff className="sm" />, className: 'full-access' },
};

const APPROVAL_CHOICES: SelectOption<ApprovalMode>[] = (Object.keys(APPROVAL_MODES) as ApprovalMode[]).map((mode) => ({
  value: mode,
  ...APPROVAL_MODES[mode],
  ...APPROVAL_MODE_LOOKS[mode],
}));

function isAsked(item: TranscriptItem): item is Extract<TranscriptItem, { kind: 'question' | 'trust' | 'approval' }> {
  return (item.kind === 'question' || item.kind === 'trust' || item.kind === 'approval') && item.state === 'asked';
}

function leftOff(parts: DraftParts | undefined, projects: Project[], hasLinkedMachines: boolean): NewSessionChoices | undefined {
  const choices = draftChoices(parts);
  const picked = draftProject(parts);
  const kept = projects.some((p) => p.id === choices?.projectId) || (picked?.id === choices?.projectId && isHidden(picked, projects, hasLinkedMachines));
  return parts && holdsPrompt(parts) && kept ? choices : undefined;
}

function isHidden(project: Project | undefined, projects: Project[], hasLinkedMachines: boolean): boolean {
  return !!project && (hasLinkedMachines || !runsHere(project)) && !projects.some((p) => p.id === project.id);
}

function FixedBranch({ name }: { name: string }) {
  return (
    <span className="pick fixed" title={name}>
      <GitBranch className="sm" />
      <b className="tech">{name}</b>
    </span>
  );
}

function FetchWarning({ error, retrying, onRetry, onClosedUnder }: { error: string; retrying: boolean; onRetry: () => void; onClosedUnder: () => void }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const goneWhileOpen = useRef<() => void>(undefined);
  goneWhileOpen.current = open ? onClosedUnder : undefined;
  useEffect(() => () => goneWhileOpen.current?.(), []);
  return (
    <span role="status">
      <button ref={trigger} type="button" className="icon-btn sm fetch-warning" title={FETCH_WARNING} aria-label={FETCH_WARNING} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)}>
        <TriangleAlert className="sm" />
      </button>
      {open && (
        <Popover anchor={trigger} role="dialog" label={FETCH_WARNING} className="fetch-warning-popover" onClose={() => setOpen(false)}>
          <b>{FETCH_WARNING}</b>
          <div className="muted">
            <ErrorText text={error} />
          </div>
          <button type="button" data-autofocus aria-disabled={retrying} onClick={() => !retrying && onRetry()}>
            <RotateCw className="sm" />
            {retrying ? 'Retrying…' : 'Retry'}
          </button>
        </Popover>
      )}
    </span>
  );
}

const FETCH_WARNING = "Couldn't refresh origin, using what's here.";

function workingCopyChoices(offersWorktrees: boolean, offersExisting: boolean, checkoutBranch: string | undefined): { value: FormWorkingCopy; label: string }[] {
  return [
    ...(offersWorktrees ? [{ value: 'worktree' as const, label: 'New worktree' }] : []),
    ...(offersWorktrees && offersExisting ? [{ value: 'existing' as const, label: 'Existing branch' }] : []),
    checkoutChoice(checkoutBranch),
  ];
}

function checkoutChoice(branch: string | undefined): { value: 'checkout'; label: string } {
  return { value: 'checkout', label: branch ? `Checkout (${branch})` : 'Checkout' };
}

type ForkPlace = 'worktree' | 'checkout';

function forkPlace({ worktree }: ForkOrigin, branches: Branches | undefined): ForkPlace | undefined {
  if (!worktree) return 'checkout';
  return !branches || branches.worktrees.some(({ path }) => path === worktree.path) ? 'worktree' : undefined;
}

function forkWorkingCopies(place: ForkPlace, checkoutBranch: string | undefined): { value: FormWorkingCopy; label: string }[] {
  if (place === 'checkout') return [checkoutChoice(checkoutBranch)];
  return [
    { value: 'existing', label: 'Same worktree' },
    { value: 'copy', label: 'Copy of the worktree' },
  ];
}

function useBranches(projectId: number | undefined, noGit: boolean): { listed: Loaded<Branches>; refresh: () => void; refreshing: boolean } {
  const api = useApi();
  const [listed, setListed] = useState<{ projectId: number; generation: number; result: NonNullable<Loaded<Branches>> }>();
  const [generation, setGeneration] = useState(0);
  useEffect(() => {
    if (projectId === undefined) return;
    let current = true;
    api
      .invoke('projects.branches', { id: projectId })
      .then((value) => current && setListed({ projectId, generation, result: { value } }))
      .catch((e: unknown) => current && setListed({ projectId, generation, result: { error: (e as Error).message } }));
    return () => {
      current = false;
    };
  }, [api, projectId, noGit, generation]);
  const refresh = useCallback(() => setGeneration((n) => n + 1), []);
  const shown = listed && listed.projectId === projectId ? listed : undefined;
  return { listed: shown?.result, refresh, refreshing: !!shown && shown.generation !== generation };
}

export type SessionCommand =
  | 'archive'
  | 'reopen'
  | 'delete'
  | 'openMergeRequest'
  | 'requestMergeRequest'
  | 'linkMergeRequest'
  | 'toggleMergeRequest'
  | 'openInEditor'
  | 'openInTerminal'
  | 'retry'
  | 'markUnread'
  | 'snooze'
  | 'wake'
  | 'rename'
  | 'toggleSideArea'
  | 'toggleChanges'
  | 'reviewChanges'
  | 'toggleOutline'
  | 'sessionDetails'
  | 'toggleTerminal';

type ConversationPart = TurnPart | TurnWork | ToolRun;
type ShownPart = DelegationPart<ConversationPart>;

const keyOf = (part: TurnPart): number => ('said' in part ? part.said[0]!.id : part.id);

export function SessionView({
  session,
  replyRequest = 0,
  turnRequest,
  command,
  onCommandDone,
  onRetryableChange,
  onOpenSession,
  onBackToForm,
  onFork,
}: {
  session: Session;
  replyRequest?: number;
  turnRequest?: { itemId: number };
  command?: SessionCommand;
  onCommandDone?: () => void;
  onRetryableChange?: (retryable: boolean) => void;
  onOpenSession?: (session: Session) => void;
  onBackToForm?: (projectId: number, restore: NewSessionRestore) => void;
  onFork?: (fork: MessageFork) => void;
}) {
  const api = useApi();
  const transcript = useTopic('transcript', { sessionId: session.id });
  const items = transcript ?? NO_ITEMS;
  const subagents = useTopic('subagents', { sessionId: session.id }) ?? [];
  const [viewing, setViewing] = useState<string>();
  useEffect(() => setViewing(undefined), [session.id]);
  const viewed = viewing === undefined ? undefined : subagents.find((s) => s.id === viewing);
  const project = useShownProjects()?.find((p) => p.id === session.projectId);
  const machine = useMachineRunning(session.id);
  const reconnecting = !!machine?.reconnecting;
  const hasGit = usesGit(session, project);
  const announcedCommands = useTopic('agentCommands', { sessionId: session.id }) ?? undefined;
  const { commands, refresh: refreshCommands } = useAgentCommands(project?.id, announcedCommands, session.agent);
  const removedProject = useRemovedProject(session.projectId);
  const readOnly = session.status === 'archived' && !project;
  const [error, setError] = useState<string>();
  const [popover, setPopover] = useState<HeaderPopover>();
  const noWorktree = awaitsWorktree(session);
  const setup = settingUp(session);
  const runsTerminals = canRunTerminals(session);
  const terminals = useTopic('terminals', { sessionId: session.id });
  const panels = usePanels(session.id, hasGit);
  const { side, dock } = panels.state;
  const sideShown = panels.sideShown && !noWorktree;
  useSideShown(panels.ready ? !noWorktree && (sideShown || !!panels.review) : undefined);
  const hasDock = !noWorktree && (runsTerminals || panelsIn(dock).length > 0);
  const archiver = useArchive();
  const reopener = useReopen();
  const deleter = useDelete();
  const markUnread = useMarkUnread();
  const toast = useToast();
  const actionFailed = (message: string | undefined) => {
    if (message !== undefined) toast.show({ message, failed: true });
  };
  const conversation = useRef<HTMLDivElement>(null);
  const [zoomedOut, setZoomedOut] = useState(false);
  const focusConversation = () => {
    if (zoomedOut) return setZoomedOut(false);
    const chat = conversation.current;
    if (!chat) return;
    chat.dataset.keyboardFocus = '';
    chat.focus();
  };
  const focusAsked = () => {
    const main = conversation.current?.closest('main');
    const own = (selector: string) => [...(main?.querySelectorAll<HTMLElement>(selector) ?? [])].find((element) => !element.closest('[data-sessions-ask]'));
    const asked = own('.composer[data-asked]') ?? own('[data-asked]');
    if (asked) asked.focus();
    else focusConversation();
  };
  const goTo = (subagentId: string | undefined) => {
    flushSync(() => {
      setPopover(undefined);
      setViewing(subagentId);
      setZoomedOut(false);
    });
    if (isFocusLost()) focusConversation();
  };
  const viewedAsk = viewed && items.find((i): i is SubagentAsk => (i.kind === 'question' || i.kind === 'approval') && i.state === 'asked' && i.subagent?.id === viewed.id);
  const menu = useSessionMenu(session, actionFailed);
  const status = statusOf(session);
  const working = session.status === 'working';
  const agentWorking = working && !session.backgroundOnly && !noWorktree;
  const stopSubagent = session.canStopSubagents ? (subagentId: string) => void runCommand(() => api.invoke('sessions.stopSubagent', { id: session.id, subagentId })) : undefined;
  const unshownError = !session.setup && session.waitingReason === 'error' && session.error && !items.some((i) => i.kind === 'error') ? session.error : undefined;
  const environment = useTopic('environments')?.find((e) => e.id === project?.checkout.environmentId);
  const environmentRunning = environment?.state === 'connected';
  const imageSource = useMemo(() => ({ sessionId: session.id, running: environmentRunning }), [session.id, environmentRunning]);
  const starting = working && (environment?.state === 'idle' || environment?.state === 'starting' || environment?.state === 'disconnected');
  const showsWorkingLine = agentWorking && !starting && !session.setup && !items.some(isAsked);
  const going = goingOn(session, items);
  const retryable = going === 'retry';
  const waitsOnLimit = awaitedLimitReset(session, items) !== undefined;
  const firstAsked = session.status === 'waiting' ? items.find(isAsked) : undefined;
  const asked = firstAsked !== undefined;
  const pickersDisabled = working || asked || readOnly || !!session.worktreeMissing;
  const { agentConfig } = session;
  const sessionModels = useSessionModels(session, project?.id);
  const offeredModels = listedModels(sessionModels.listed);
  const primaryAgents = useSessionPrimaryAgents(session, project?.id);
  const primaryAgent = primaryAgentOf(session);
  const shownModel = session.model ?? agentConfig?.model;
  const shownEfforts = agentConfig && agentConfig.model === shownModel ? agentConfig.efforts : effortsOf(sessionModels.listed, shownModel);
  const [hasTyped, setHasTyped] = useState(false);
  const typedText = useRef('');
  const [answeredStep] = useDraftPart<string>(sessionDraft(session.id), ANSWERED_STEP);
  useDropSettledQuestions(session.id, items);
  const { panel, freeAnswer, stepKey, onTyped, onKeyDown: onQuestionKey } = useQuestionPanel(
    session.id,
    firstAsked?.kind === 'question' ? firstAsked : undefined,
    (itemId, answer) => api.invoke('sessions.answer', { id: session.id, itemId, answer }),
    () => (hasTyped ? typedText.current : ''),
  );
  const loaded = transcript !== undefined;
  useEffect(() => {
    if (loaded && stepKey !== undefined && answeredStep === stepKey) onTyped(typedText.current);
  }, [loaded]);
  const latestQuestionKey = useRef(onQuestionKey);
  latestQuestionKey.current = onQuestionKey;
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const elsewhere = event.target instanceof Element && event.target.closest('[data-sessions-ask]');
      if (!elsewhere && !isSessionCovered()) latestQuestionKey.current(event);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    if (!command) return;
    onCommandDone?.();
    setError(undefined);
    const { id } = session;
    const runs: Record<SessionCommand, () => Promise<void>> = {
      archive: () => archiver.archive(session),
      reopen: () => reopener.reopen(session),
      delete: async () => deleter.delete(session),
      openMergeRequest: () => api.invoke('links.open', { url: session.mergeRequest!.url }),
      requestMergeRequest: () => api.invoke('sessions.requestMergeRequest', { id }),
      linkMergeRequest: async () => showMergeRequest('link'),
      toggleMergeRequest: async () => panels.toggle('merge-request'),
      openInEditor: () => api.invoke('sessions.openInEditor', { id }),
      openInTerminal: () => api.invoke('sessions.openInTerminal', { id }),
      retry: () => (retryable ? api.invoke('sessions.retry', { id }) : Promise.resolve()),
      markUnread: () => markUnread(session),
      snooze: async () => setPopover({ kind: 'snooze' }),
      wake: () => api.invoke('sessions.snooze', { id, until: null }),
      rename: async () => setPopover({ kind: 'rename' }),
      toggleSideArea: async () => panels.toggleArea('side'),
      toggleChanges: async () => panels.toggle('changes'),
      reviewChanges: async () => panels.toggleReview('changes'),
      toggleOutline: async () => {
        if (zoomedOut) return setZoomedOut(false);
        setViewing(undefined);
        setDelegationFilter('all');
        setZoomingOut(outlineTurns.length > 0);
      },
      sessionDetails: async () => setPopover((open) => (open?.kind === 'details' ? undefined : { kind: 'details', from: 'title' })),
      toggleTerminal: async () => {
        if (runsTerminals) panels.toggleTerminal();
      },
    };
    runs[command]().catch((e: unknown) => actionFailed((e as Error).message));
  }, [command]);
  useEffect(() => {
    onRetryableChange?.(retryable);
  }, [retryable]);
  useEffect(() => () => onRetryableChange?.(false), []);

  const tail = useConversationTail(items, conversation);
  const { foot } = tail;
  const [delegationFilter, setDelegationFilter] = useState<DelegationFilter>('all');
  const delegates = nestedSessions(session, useTopic('sessions')).length > 0;
  const [showingTurn, setShowingTurn] = useState<number>();
  useLayoutEffect(() => {
    if (showingTurn === undefined) return;
    setShowingTurn(undefined);
    tail.showTurn(showingTurn);
  }, [showingTurn]);
  useLayoutEffect(foot.goToFoot, [viewing]);
  const [zoomingOut, setZoomingOut] = useState(false);
  useLayoutEffect(() => {
    if (!zoomingOut) return;
    setZoomingOut(false);
    setZoomedOut(true);
  }, [zoomingOut]);
  const shownTurnRequest = useRef<{ itemId: number }>(undefined);
  useEffect(() => {
    if (!turnRequest || turnRequest === shownTurnRequest.current || !items.length) return;
    shownTurnRequest.current = turnRequest;
    setZoomedOut(false);
    tail.showTurn(turnRequest.itemId);
  }, [turnRequest, items]);

  useEffect(() => {
    if (session.unread) api.invoke('sessions.setUnread', { id: session.id, unread: false }).catch(() => {});
  }, [session.id, session.updatedAt]);

  const [pending, setPending] = useKeptState<PendingComment[]>(sessionDraft(session.id), 'comments', []);
  const comments = useMemo(() => pending.map((p) => p.comment), [pending]);
  const [reply, setReply] = useKeptState<string | undefined>(sessionDraft(session.id), 'reply', undefined);
  const [replyFocus, setReplyFocus] = useState(0);
  const send = async (prompt: string, attachments: NewAttachment[]) => {
    setError(undefined);
    try {
      if (freeAnswer) return await freeAnswer.send(prompt);
      const replying = reply !== undefined && !prompt.trim().startsWith('/');
      const text = replying ? replyPrompt(reply, prompt) : prompt;
      if (!(await reopener.send(session, { prompt: text, ...(attachments.length ? { attachments } : {}), ...(comments.length ? { comments } : {}) }))) return false;
      setPending([]);
      if (replying) setReply(undefined);
      setZoomedOut(false);
      tail.backToLatest();
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    }
  };

  const drafts = useDraftKeeper();
  const discardSetup = async () => {
    await api.invoke('sessions.discardSetup', { id: session.id });
    return { sent: drafts.take(setupDraft(session.id)), followUp: drafts.take(sessionDraft(session.id)) };
  };
  const backToForm = async () => {
    const failure = session.setup?.steps.find((step) => step.state === 'failed')?.error;
    const startedWith = items.find((item) => item.kind === 'user')?.text ?? '';
    const { sent, followUp } = await discardSetup();
    const typed = drafts.take(NEW_SESSION_DRAFT);
    const drafted = [sent, followUp, typed];
    const neverTyped = sent ? '' : startedWith;
    const text = [neverTyped, ...drafted.map(draftText)]
      .filter(Boolean)
      .join('\n');
    const files = joinedFiles(...drafted.map(draftFiles));
    drafts.keep(NEW_SESSION_DRAFT, { text, caret: text.length, files });
    onBackToForm?.(session.projectId, { choices: draftChoices(sent) ?? choicesOf(session), error: failure });
  };

  const composerSituation = (): string | undefined => {
    if (machine?.reconnecting) return `Reconnecting to ${machine.name}. You can write, and send when it is back.`;
    if (setup === 'failed') return "This Session couldn't be set up.";
    if (noWorktree) return 'You can write the next message while it sets up…';
    if (agentWorking) return `Queue a message for when ${session.agent} finishes…`;
    if (freeAnswer) return freeAnswer.placeholder;
    if (firstAsked?.kind === 'approval') return 'Approve or deny the request above to go on.';
    if (asked) return 'Answer the question above to go on.';
    if (readOnly) return removedProject ? "This Session's Project was removed." : 'This Session is archived.';
    if (session.worktreeMissing) return "This Session's worktree is missing; it can only be archived.";
    return undefined;
  };
  const situation = composerSituation();

  const runCommand = async (run: () => Promise<unknown>): Promise<boolean> => {
    setError(undefined);
    try {
      await run();
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    }
  };
  const openLink = (url: string) => void api.invoke('links.open', { url }).catch((e: unknown) => actionFailed((e as Error).message));
  const retry = () => runCommand(() => api.invoke('sessions.retry', { id: session.id }));
  const goOn = () => void runCommand(() => api.invoke('sessions.continue', { id: session.id }));
  const offeredOn = (item: TranscriptItem) => (item === lastOfConversation(items)[0] ? going : undefined);
  const runUserCommand = (command: string) =>
    runCommand(async () => {
      await api.invoke('sessions.runUserCommand', { id: session.id, command });
      setZoomedOut(false);
      tail.backToLatest();
    });
  const userCommandsHistory = useMemo(() => items.flatMap((item) => (item.kind === 'user-command' ? [item.command] : [])).filter((command, at, all) => command !== all[at + 1]), [items]);
  const takesUserCommands = session.status !== 'archived' && !session.worktreeMissing && setup !== 'failed';
  const canRunNow = canRunUserCommands(session);
  const userCommandActions: UserCommandActions | undefined = takesUserCommands
    ? {
        stop: (itemId) => void runCommand(() => api.invoke('sessions.stopUserCommand', { id: session.id, itemId })),
        hold: (itemId, held) => void runCommand(() => api.invoke('sessions.holdUserCommand', { id: session.id, itemId, held })),
        ...(!asked && { send: () => void runCommand(() => api.invoke('sessions.sendUserCommands', { id: session.id })) }),
        ...(canRunNow && { runAgain: (command: string) => void runUserCommand(command) }),
      }
    : undefined;
  const stopsUserCommands = working && !agentWorking && !!session.runningUserCommands;
  const atLimitReset: AtLimitReset | undefined = waitsOnLimit
    ? {
        label: going === 'retry' ? 'Retry when the limit resets' : 'Continue when the limit resets',
        continuesAt: session.continuesAt,
        schedule: () => void runCommand(() => api.invoke('sessions.continueAtReset', { id: session.id, scheduled: true })),
        cancel: () => void runCommand(() => api.invoke('sessions.continueAtReset', { id: session.id, scheduled: false })),
      }
    : undefined;

  const composerDisabled = readOnly || (asked && !freeAnswer) || !!session.worktreeMissing || setup === 'failed';
  const commentOnConversation = (event: ReactMouseEvent<HTMLElement>) => {
    const selection = window.getSelection();
    const inside = selection && selection.rangeCount > 0 && event.currentTarget.contains(selection.getRangeAt(0).commonAncestorContainer);
    const passage = inside ? selectedText() : '';
    const code = codeRightClicked(event);
    const quote = passage.trim() ? (code === undefined ? passage.trim() : passage.replace(/^\s*\n/, '').trimEnd()) : (code ?? '');
    if (!quote.trim()) return;
    addToContextMenu(event, [
      {
        label: 'Comment…',
        icon: MessageSquareQuote,
        disabled: composerDisabled || !!freeAnswer,
        open: (anchor, close) => (
          <CommentNoteForm
            anchor={anchor}
            label="Comment on the conversation"
            quote={quote}
            onClose={close}
            onSave={(note) => {
              close();
              setPending((list) => [...list, { comment: { quote, note } }]);
            }}
          />
        ),
      },
    ]);
  };

  const replyTo = composerDisabled || freeAnswer ? undefined : (message: string) => {
    setReply(replyExcerpt(message));
    setReplyFocus((n) => n + 1);
  };

  const removeComment = (index: number) => setPending((list) => list.filter((_, i) => i !== index));
  const diffComments: DiffComments = {
    pending: pending.flatMap((p, index) => (p.range ? [{ index, comment: p.comment, range: p.range }] : [])),
    add: (comment, range) => setPending((list) => [...list, { comment, range }]),
    remove: removeComment,
  };

  const [resolved, setResolved] = useState<ReadonlyMap<string, number | undefined>>(new Map());
  const lastPollAt = session.babysit?.lastPollAt;
  const threads = useTopic('reviewThreads', { sessionId: session.id })?.filter((thread) => !resolved.has(thread.id) || resolved.get(thread.id) !== lastPollAt);
  const actOnThreads = session.status !== 'archived' && project?.forge.state === 'available';
  const reviewNotes: ReviewNotes | undefined = threads?.length
    ? {
        threads,
        forge: project?.forge.kind,
        onOpen: openLink,
        ...(actOnThreads
          ? {
              reply: (thread, body) => api.invoke('sessions.replyToReviewThread', { id: session.id, thread: thread.id, body }),
              resolve: async (thread) => {
                await api.invoke('sessions.resolveReviewThread', { id: session.id, thread: thread.id });
                setResolved((ids) => new Map(ids).set(thread.id, lastPollAt));
              },
            }
          : {}),
      }
    : undefined;

  const filterDelegations = (filter: DelegationFilter) => {
    setZoomedOut(false);
    setDelegationFilter(filter);
  };
  const showInConversation = (itemId: number) => {
    setViewing(undefined);
    setDelegationFilter('all');
    setZoomedOut(false);
    setShowingTurn(itemId);
  };
  const addPicked = (element: PickedElement) => {
    setPending((list) => [...list, { comment: { element } }]);
    setReplyFocus((n) => n + 1);
  };
  const panelContext = useSessionPanelStore({ diffComments, addPicked, reviewNotes, openSession: onOpenSession, showInConversation }, panels.show);
  const showFile = (path: string) => panelContext.show('changes', path);
  const showMergeRequest = (to?: PanelRequests['merge-request']) => panelContext.show('merge-request', to);

  const runGoing = agentWorking || asked || (session.status === 'waiting' && session.waitingReason === 'stuck');
  const subagentRuns = (item: TranscriptItem) => item.kind === 'tool' && subagentOfCall(item, subagents)?.status === 'running';
  const groupCalls = (parts: TurnPart[]) =>
    withRuns(
      parts,
      (part) => (!('said' in part) && part.kind === 'tool' && !startsSubagent(part, subagents) ? part : undefined),
      (part) => ('said' in part && part.said.every((s) => s.kind === 'thinking') ? (part.said as Array<Extract<Said, { kind: 'thinking' }>>) : undefined),
    );
  const forkable = project && !session.setup ? forkableLength(items, inRunOrAsking(session)) : -1;
  const forkOf = (item: ForkableItem | undefined) => (onFork && item && forkedLength(item) <= forkable ? () => onFork({ session, item }) : undefined);
  const shownTurns = turnsOf(tail.shown);
  const live = (turn: TranscriptItem[], at: number) => at === shownTurns.length - 1 && runGoing && !endedRunOf(turn);
  const partsOf = (turn: TranscriptItem[], at: number): ConversationPart[] =>
    live(turn, at) || turn.some(subagentRuns) ? groupCalls(turnParts(turn)) : foldWork(turn, (call) => runGoing && call.status === 'running');
  const conversationParts: ShownPart[] = delegates ? delegationParts(shownTurns, partsOf, live) : shownTurns.flatMap(partsOf);
  const outlineTurns = useMemo(() => promptedTurns(items, runGoing), [items, runGoing]);
  const needsYou = delegates ? needsYouOf(items) : [];
  const needsYouParts = (): ReactNode => {
    if (needsYou.length === 0) return <p className="needs-you-none">Nothing needs you.</p>;
    const turns = turnsOf(items);
    return needsYou.map(({ itemId, resolved }) => {
      const at = turns.findIndex(([first]) => first?.id === itemId);
      const shown = at >= 0 ? showShown({ needs: turns[at]![0] as Extract<TranscriptItem, { kind: 'user' }>, resolved, parts: partsOf(turns[at]!, -1) }, false) : <SessionAskCard item={items.find((item): item is SessionAskItem => item.kind === 'session-ask' && item.id === itemId)!} onOpen={onOpenSession} />;
      return (
        <div key={itemId} className="needs-you-entry">
          {shown}
          <ShowInConversation onShow={() => showInConversation(itemId)} />
        </div>
      );
    });
  };
  const showShown = (item: ShownPart, last: boolean): ReactNode =>
    'quiet' in item ? (
      <QuietLog key={`quiet-${item.quiet[0]!.asked.id}`} turns={item.quiet} onOpen={onOpenSession}>
        {(turn) => turn.parts.filter((part) => 'said' in part || 'work' in part || 'run' in part || part.kind !== 'user').map((part) => showPart(part, false))}
      </QuietLog>
    ) : 'needs' in item ? (
      <NeedsYouTurn key={`needs-${item.needs.id}`} asked={item.needs} resolved={item.resolved}>
        {item.parts.map((part, at) => showPart(part, last && at === item.parts.length - 1))}
      </NeedsYouTurn>
    ) : (
      showPart(item, last)
    );
  const showPart = (item: ConversationPart, last: boolean): ReactNode =>
    'run' in item ? (
      <ToolRunCard key={item.run[0]!.id} run={item.run} live={working && last} sessionId={session.id} />
    ) : 'said' in item ? (
      <AgentMessage
        key={item.said[0]!.id}
        said={item.said}
        imageSource={imageSource}
        onReply={replyTo}
        onFork={forkOf(item.said.findLast((i): i is Extract<Said, { kind: 'agent' }> => i.kind === 'agent'))}
        footer={
          item.answer && {
            agent: item.said.find((i) => i.primaryAgent)?.primaryAgent ?? session.agent,
            model: item.said.find((i) => i.model)?.model,
            models: offeredModels,
            at: saidAt(item),
          }
        }
      />
    ) : 'work' in item ? (
      <TurnWorkFold key={`work-${keyOf(item.work[0]!)}`} part={item} subagents={item.calls.filter((call) => startsSubagent(call, subagents)).length}>
        {item.work.map((part) => showPart(part, false))}
      </TurnWorkFold>
    ) : item.kind === 'user' ? (
      <UserMessage key={item.id} sessionId={session.id} parentId={session.parentId} item={item} onFork={forkOf(item)} onOpenSession={onOpenSession} />
    ) : item.kind === 'tool' ? (
      startsSubagent(item, subagents) ? (
        <SubagentCard
          key={item.id}
          subagent={subagentOfCall(item, subagents)!}
          sessionModel={session.model ?? agentConfig?.model}
          models={offeredModels}
          onOpen={() => goTo(subagentOfCall(item, subagents)!.id)}
          onStop={stopSubagent && (() => stopSubagent(subagentOfCall(item, subagents)!.id))}
        />
      ) : (
        <ToolCard key={item.id} item={item} sessionId={session.id} />
      )
    ) : item.kind === 'plan' ? (
      <PlanCard key={item.id} item={item} />
    ) : item.kind === 'compaction' ? (
      <CompactionDivider key={item.id} item={item} />
    ) : item.kind === 'question' ? (
      item.id !== firstAsked?.id && <QuestionCard key={item.id} item={item} />
    ) : item.kind === 'approval' ? (
      <ApprovalCard key={item.id} item={item} onDecide={(decision, message) => api.invoke('sessions.approve', { id: session.id, itemId: item.id, decision, ...(message ? { message } : {}) })} />
    ) : item.kind === 'user-command' ? (
      <UserCommandCard key={item.id} item={item} actions={userCommandActions} />
    ) : item.kind === 'trust' ? (
      <TrustCard key={item.id} item={item} project={project?.name} onTrust={(trusted) => api.invoke('sessions.trust', { id: session.id, itemId: item.id, trusted })} />
    ) : item.kind === 'interruption' ? (
      <Interruption key={item.id} item={item} onContinue={offeredOn(item) === 'continue' ? goOn : undefined} />
    ) : item.kind === 'model' ? (
      <ModelMarker key={item.id} item={item} models={offeredModels} />
    ) : item.kind === 'forked' ? (
      <ForkedDivider key={item.id} item={item} onOpen={onOpenSession} />
    ) : item.kind === 'merge-request-refused' ? (
      <div key={item.id} className="interruption" role="note">
        <TriangleAlert className="sm" />
        <span>
          Couldn't link Merge request <span className="tech">{item.mergeRequest}</span>: {item.reason}
        </span>
      </div>
    ) : item.kind === 'issue-refused' ? (
      <div key={item.id} className="interruption" role="note">
        <TriangleAlert className="sm" />
        <span>
          Couldn't link issue <span className="tech">{item.issue}</span>: {item.reason}
        </span>
      </div>
    ) : item.kind === 'merge-request' ? (
      <MergeRequestCard key={item.id} item={item} forge={project?.forge.kind} onOpen={() => openLink(item.url)} />
    ) : item.kind === 'feedback' ? (
      <FeedbackCard
        key={item.id}
        item={item}
        forge={project?.forge.kind}
        readOnly={session.status === 'archived' || !!session.worktreeMissing}
        onOpen={openLink}
        onSend={() => api.invoke('sessions.sendFeedback', { id: session.id, itemId: item.id })}
        onShowPlace={hasGit ? showFile : undefined}
      />
    ) : item.kind === 'feedback-info' ? (
      <FeedbackInfoCard key={item.id} item={item} onOpen={() => openLink(item.url)} />
    ) : item.kind === 'html' ? (
      <PageCard key={item.id} sessionId={session.id} item={item} onOpenLink={openLink} />
    ) : item.kind === 'merge-request-ended' ? (
      <MergeRequestEndedCard
        key={item.id}
        item={item}
        forge={project?.forge.kind}
        sessionId={session.id}
        offersBranch={!!branchToOffer(item, session) && session.status === 'archived' && !readOnly}
        onArchive={!item.archived && session.status !== 'archived' ? () => archiver.archive(session) : undefined}
      />
    ) : item.kind === 'auto-archived' ? (
      <AutoArchivedCard key={item.id} days={item.days} />
    ) : item.kind === 'model-gone' ? (
      <ModelGoneNote key={item.id} model={item.model} used={item.used} />
    ) : item.kind === 'notifications-paused' ? (
      <NotificationsPaused key={item.id} turns={item.turns} />
    ) : item.kind === 'session-ask' ? (
      <div key={item.id} data-item-id={item.id}>
        <SessionAskCard item={item} onOpen={onOpenSession} />
      </div>
    ) : (
      <ErrorCard
        key={item.id}
        error={item}
        onRetry={offeredOn(item) === 'retry' ? retry : undefined}
        onContinue={offeredOn(item) === 'continue' ? goOn : undefined}
        atLimitReset={offeredOn(item) ? atLimitReset : undefined}
      />
    );
  const StatusGlyph = status.icon;
  const statusIcon = <StatusGlyph className="sm" />;
  return (
    <SessionPanelProvider value={panelContext}>
    <main className="main" aria-label="Session">
      <SessionHeader
        session={session}
        project={project}
        removedProject={removedProject}
        status={{ ...status, icon: spins(session) ? <span className="spin">{statusIcon}</span> : statusIcon }}
        flags={isSnoozed(session) && <Snoozed session={session} onError={actionFailed} />}
        popover={popover}
        onPopover={setPopover}
        side={noWorktree ? undefined : { shown: sideShown, onToggle: () => panels.toggleArea('side') }}
        dock={hasDock ? { shown: dock.open, onToggle: () => panels.toggleArea('dock') } : undefined}
        menu={menu}
        trail={viewed && <SubagentTrail session={session} subagent={viewed} subagents={subagents} asking={viewedAsk} onGoTo={goTo} onContextMenu={menu.onContextMenu} />}
        onShowChanges={() => panels.show('changes')}
        onShowMergeRequest={showMergeRequest}
        onShowBrowser={() => panels.show('browser')}
        onShowIssue={() => panels.show('issue')}
        onShowSessions={() => panels.show('sessions')}
        onOpenSubagent={goTo}
        onArchive={() => void archiver.archive(session).catch((e: unknown) => actionFailed((e as Error).message))}
        onError={actionFailed}
      >
        {archiver.dialog}
        {deleter.dialog}
        {reopener.dialog}
        {menu.dialogs}
      </SessionHeader>
      <div className={panels.review ? 'session-body reviewing' : 'session-body'}>
        <div className="convo">
          {viewed ? (
            <SubagentView
              session={session}
              subagent={viewed}
              subagents={subagents}
              asking={viewedAsk}
              escapes={!panels.review && !(panels.drawer && sideShown)}
              onGoTo={goTo}
              onStop={stopSubagent}
            />
          ) : (
          <>
          {delegates && <DelegationFilterBar filter={delegationFilter} needing={needsYou.filter((n) => !n.resolved).length} onFilter={filterDelegations} />}
          <ConversationOutline
            conversation={conversation}
            turns={delegationFilter === 'all' ? outlineTurns : []}
            zoomedOut={zoomedOut}
            onZoom={setZoomedOut}
            onShowTurn={tail.showTurn}
            onShowStart={tail.showStart}
          >
            <div ref={foot.attach} className="chat" role="log" aria-label="Conversation" tabIndex={-1} onPointerDown={(e) => delete e.currentTarget.dataset.keyboardFocus} onContextMenu={commentOnConversation}>
              {tail.hasEarlier && delegationFilter === 'all' && <EarlierTurns conversation={conversation} showingFrom={tail.shown[0]?.id} onShow={tail.showEarlier} />}
              {delegationFilter === 'needs' ? needsYouParts() : withDays(conversationParts, shownAt, (part, at, parts) => showShown(part, at === parts.length - 1))}
              {unshownError && <ErrorCard error={{ message: unshownError }} />}
              {session.setup && <SetupCard session={session} onBack={backToForm} onDiscard={async () => void (await discardSetup())} />}
              {starting && environment && (
                <div className="tools">
                  <div className="tool" role="status">
                    <div className="tool-head">
                      <span className="spin">
                        <LoaderCircle className="sm" />
                      </span>
                      <span className="grow">{`Starting ${environment.label}…`}</span>
                    </div>
                  </div>
                </div>
              )}
              {showsWorkingLine && delegationFilter === 'all' && <WorkingLine sessionId={session.id} />}
              <ErrorAlert error={error} />
            </div>
          </ConversationOutline>
          <Composer
            agent={session.agent}
            agentPicker={primaryAgent === undefined ? undefined : null}
            placeholder={situation ?? (session.status === 'archived' ? 'Reply to reopen this Session…' : `Reply to ${session.agent}…`)}
            tips={situation === undefined}
            disabled={composerDisabled}
            held={reconnecting || noWorktree || (!loaded && answeredStep !== undefined)}
            dock={panel && { ref: panel.ref, label: 'Question', above: <QuestionHead panel={panel} />, below: panel.buttons }}
            clearKey={stepKey}
            clearKeyKnown={loaded}
            onDraftChange={(draft) => {
              typedText.current = draft;
              setHasTyped(draft.trim() !== '');
              onTyped(draft);
            }}
            focusRequest={replyRequest + replyFocus}
            onSend={send}
            canAttach={!freeAnswer}
            loadFiles={readOnly || session.worktreeMissing || noWorktree ? undefined : () => api.invoke('sessions.files', { id: session.id })}
            loadSubagentTypes={(fresh) => api.invoke('sessions.subagentTypes', { id: session.id, fresh })}
            commands={commands}
            refreshCommands={refreshCommands}
            comments={freeAnswer ? undefined : comments}
            onRemoveComment={removeComment}
            onEditComment={(index, note) => setPending((list) => list.map((p, i) => (i === index ? withNote(p, note) : p)))}
            reply={freeAnswer ? undefined : reply}
            onRemoveReply={() => setReply(undefined)}
            onEscape={focusConversation}
            onDisabledWithFocus={focusAsked}
            draftKey={sessionDraft(session.id)}
            queueing={agentWorking}
            tools={
              <>
                <AgentOptions
                  agent={session.agent}
                  models={sessionModels.listed}
                  model={shownModel}
                  efforts={shownEfforts}
                  effort={session.effort ?? agentConfig?.effort}
                  primaryAgent={{
                    offered: primaryAgents.offered,
                    current: primaryAgent,
                    fixed: session.primaryAgentFixed,
                    onPick: (picked) => void runCommand(() => api.invoke('sessions.setModel', { id: session.id, primaryAgent: picked })),
                  }}
                  disabled={pickersDisabled}
                  onOpen={() => {
                    sessionModels.refresh();
                    primaryAgents.refresh();
                  }}
                  onModel={(model) => void runCommand(() => api.invoke('sessions.setModel', { id: session.id, model }))}
                  onEffort={(effort) => void runCommand(() => api.invoke('sessions.setModel', { id: session.id, effort }))}
                />
                {session.fullAccess && <FullAccessMark labelled />}
              </>
            }
            gauge={session.context && <ContextGauge context={session.context} />}
            onStop={agentWorking || stopsUserCommands || stopsBackgroundCommands(session) ? () => void runCommand(() => api.invoke('sessions.stop', { id: session.id })) : undefined}
            commandLine={takesUserCommands && !freeAnswer ? { history: userCommandsHistory, held: reconnecting || !canRunNow, powerShell: environment?.bridge?.os === 'windows', run: runUserCommand } : undefined}
            stopLabel={agentWorking ? undefined : stopsUserCommands ? 'Stop the running commands' : 'Stop the Background commands'}
            queue={
              session.queue && session.status !== 'archived' ? (
                <Queue
                  queue={session.queue}
                  steer={agentWorking && !!session.canSteer}
                  onSendNow={(queuedId) => void runCommand(() => api.invoke('sessions.sendNow', { id: session.id, queuedId }))}
                  onSteer={(queuedId) => void runCommand(() => api.invoke('sessions.steer', { id: session.id, queuedId }))}
                  onRemove={(queuedId) => void runCommand(() => api.invoke('sessions.removeQueued', { id: session.id, queuedId }))}
                  onEdit={(queuedId, text) => runCommand(() => api.invoke('sessions.editQueued', { id: session.id, queuedId, text }))}
                  onEditLost={() => setError('The queued message was sent before your edit was saved.')}
                />
              ) : undefined
            }
          />
          </>
          )}
        </div>
        {panels.ready && !noWorktree && (sideShown || panels.review) && (
          <PanelArea area="side" session={session} project={project} terminals={terminals} control={panels} onError={actionFailed} />
        )}
        {panels.ready && !noWorktree && <PanelDropStrips control={panels} shown={{ side: sideShown || !!panels.review, dock: hasDock && dock.open }} />}
      </div>
      {panels.ready && hasDock && dock.open && (
        <PanelArea area="dock" session={session} project={project} terminals={terminals} control={panels} onError={actionFailed} />
      )}
    </main>
    </SessionPanelProvider>
  );
}

function SetupCard({ session, onBack, onDiscard }: { session: Session; onBack: () => Promise<void>; onDiscard: () => Promise<void> }) {
  const failed = settingUp(session) === 'failed';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const run = (action: () => Promise<void>) => async () => {
    setBusy(true);
    setError(undefined);
    try {
      await action();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <section className={failed ? 'setup-card failed' : 'setup-card'} aria-label="Setup">
      <h4>
        {failed ? (
          <OctagonX className="sm st-setup-failed" />
        ) : (
          <span className="spin">
            <LoaderCircle className="sm" />
          </span>
        )}
        {failed ? "Couldn't set up this Session" : 'Setting up'}
      </h4>
      <ul className="setup-steps" aria-live="polite">
        {session.setup?.steps.map((step) => <SetupStepLine key={step.kind} step={step} agent={session.agent} />)}
      </ul>
      {failed && (
        <div className="setup-actions">
          <button type="button" className="primary" disabled={busy} onClick={run(onBack)}>
            Back to the form
          </button>
          <button type="button" disabled={busy} onClick={run(onDiscard)}>
            Discard
          </button>
        </div>
      )}
      <ErrorAlert error={error} />
    </section>
  );
}

function setupStepLabel(step: SetupStep, agent: string): string {
  switch (step.kind) {
    case 'name':
      return 'Naming your Session';
    case 'fetch':
      return 'Fetching origin';
    case 'worktree':
      return `Creating worktree on ${step.branch ?? 'a new branch'}`;
    case 'script':
      return 'Running the worktree script';
    case 'agent':
      return `Starting ${agent}`;
  }
}

function SetupStepLine({ step, agent }: { step: SetupStep; agent: string }) {
  const label = setupStepLabel(step, agent);
  return (
    <li data-state={step.state}>
      {step.state === 'done' ? (
        <Check className="sm" aria-label="Done" />
      ) : step.state === 'running' ? (
        <span className="spin">
          <LoaderCircle className="sm" aria-label="Running" />
        </span>
      ) : step.state === 'failed' ? (
        <X className="sm" aria-label="Failed" />
      ) : (
        <Dot className="sm" aria-label="To do" />
      )}
      <span className="grow">
        {step.state === 'running' ? `${label}…` : label}
        {step.unfetched && (
          <span className="muted" title={step.unfetched}>
            {' (offline, using local refs)'}
          </span>
        )}
        {step.state === 'failed' && step.error && (
          <span role="alert">
            : <ErrorText text={step.error} />
          </span>
        )}
      </span>
    </li>
  );
}

const NO_ITEMS: TranscriptItem[] = [];
const TURNS_BEFORE_FORK = 3;

function ConversationSoFar({ fork, environmentRunning }: { fork: ForkOrigin; environmentRunning: boolean }) {
  const items = useTopic('transcript', { sessionId: fork.sessionId }) ?? [];
  const message = items[fork.itemId];
  const turns = message?.kind === 'user' || message?.kind === 'agent' ? turnsOf(items.slice(0, forkedLength(message))) : [];
  if (!turns.length) return null;
  const earlier = Math.max(0, turns.length - TURNS_BEFORE_FORK);
  const show = (part: ConversationPart): ReactNode => {
    if ('run' in part) return <ToolRunCard key={part.run[0]!.id} run={part.run} live={false} sessionId={fork.sessionId} />;
    if ('said' in part) return <AgentMessage key={part.said[0]!.id} said={part.said} imageSource={{ sessionId: fork.sessionId, running: environmentRunning }} footer={part.answer && { at: saidAt(part) }} />;
    if ('work' in part)
      return (
        <TurnWorkFold key={`work-${keyOf(part.work[0]!)}`} part={part} subagents={0}>
          {part.work.map(show)}
        </TurnWorkFold>
      );
    switch (part.kind) {
      case 'user':
        return <UserMessage key={part.id} sessionId={fork.sessionId} item={part} />;
      case 'tool':
        return <ToolCard key={part.id} item={part} sessionId={fork.sessionId} />;
      case 'plan':
        return <PlanCard key={part.id} item={part} />;
      case 'compaction':
        return <CompactionDivider key={part.id} item={part} />;
      case 'question':
        return <QuestionCard key={part.id} item={part} />;
      case 'interruption':
        return <Interruption key={part.id} item={part} />;
      case 'forked':
        return <ForkedDivider key={part.id} item={part} />;
      case 'error':
        return <ErrorCard key={part.id} error={part} />;
      default:
        return null;
    }
  };
  return (
    <div className="conversation-so-far" role="log" aria-label="Conversation so far">
      {earlier > 0 && <p className="muted carried-too">{earlier === 1 ? '1 earlier turn is carried over too.' : `${earlier} earlier turns are carried over too.`}</p>}
      {turns.slice(earlier).flatMap((turn) => foldWork(turn, () => false).map(show))}
    </div>
  );
}

function EarlierTurns({ conversation, showingFrom, onShow }: { conversation: RefObject<HTMLDivElement | null>; showingFrom: number | undefined; onShow: () => void }) {
  const marker = useRef<HTMLButtonElement>(null);
  const show = useRef(onShow);
  show.current = onShow;
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined' || !marker.current) return;
    const observer = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && show.current(), { root: conversation.current });
    observer.observe(marker.current);
    return () => observer.disconnect();
  }, [showingFrom]);
  return (
    <button ref={marker} type="button" className="earlier-turns" onClick={onShow}>
      Show earlier messages
    </button>
  );
}

function MergeRequestCard({ item, forge, onOpen }: { item: Extract<TranscriptItem, { kind: 'merge-request' }>; forge: ForgeKind | undefined; onOpen: () => void }) {
  return (
    <div className="interruption merge-request" role="note">
      <GitPullRequest className="sm" />
      <span>
        Merge request <span className="tech">{mergeRequestRef(forge, item.number)}</span> opened
      </span>
      <span aria-hidden="true">·</span>
      <button type="button" className="link" onClick={onOpen}>
        Open
      </button>
    </div>
  );
}

const INTERRUPTIONS = {
  stop: { icon: Square, label: 'Stopped' },
  'send-now': { icon: SendHorizontal, label: 'Interrupted to send a queued message' },
  quit: { icon: CirclePause, label: 'Loom quit or crashed during this run' },
} satisfies Record<Extract<TranscriptItem, { kind: 'interruption' }>['by'], { icon: LucideIcon; label: string }>;

function Interruption({ item, onContinue }: { item: Extract<TranscriptItem, { kind: 'interruption' }>; onContinue?: () => void }) {
  const { icon: Icon, label } = INTERRUPTIONS[item.by];
  return (
    <div className="interruption" role="note">
      <Icon className="sm" />
      <span>{label}</span>
      {onContinue && (
        <>
          <span aria-hidden="true">·</span>
          <button type="button" className="link" onClick={onContinue}>
            Continue
          </button>
        </>
      )}
    </div>
  );
}

function Queue({
  queue,
  steer,
  onSendNow,
  onSteer,
  onRemove,
  onEdit,
  onEditLost,
}: {
  queue: QueuedMessage[];
  steer: boolean;
  onSendNow: (queuedId: number) => void;
  onSteer: (queuedId: number) => void;
  onRemove: (queuedId: number) => void;
  onEdit: (queuedId: number, text: string) => Promise<boolean>;
  onEditLost: () => void;
}) {
  const [editing, setEditing] = useState<number>();
  const lost = editing !== undefined && !queue.some((m) => m.id === editing);
  useEffect(() => {
    if (!lost) return;
    setEditing(undefined);
    onEditLost();
  }, [lost]);
  return (
    <ul className="queue" aria-label="Queued messages">
      {queue.map((message) =>
        editing === message.id ? (
          <QueuedMessageEditor
            key={message.id}
            message={message}
            onSave={async (text) => {
              if (await onEdit(message.id, text)) setEditing((now) => (now === message.id ? undefined : now));
            }}
            onCancel={() => setEditing(undefined)}
          />
        ) : (
          <li key={message.id}>
            <ListPlus className="sm" />
            <span className="grow ellipsis" title={withElementsFolded(message.text)}>
              {withElementsFolded(message.text)}
            </span>
            {message.userCommands && <UserCommandsCount count={message.userCommands.length} />}
            {message.attachments && (
              <span className="row muted" title={message.attachments.map((a) => a.name).join('\n')} aria-label={`${message.attachments.length} attached`}>
                <Paperclip className="sm" />
                {message.attachments.length}
              </span>
            )}
            {steer ? (
              <button type="button" onClick={() => onSteer(message.id)}>
                <Navigation className="sm" />
                Steer
              </button>
            ) : (
              <button type="button" onClick={() => onSendNow(message.id)}>
                <SendHorizontal className="sm" />
                Send now
              </button>
            )}
            <button className="icon-btn sm" type="button" title="Edit" aria-label="Edit" onClick={() => setEditing(message.id)}>
              <Pencil className="sm" />
            </button>
            <button className="icon-btn sm" type="button" title="Remove" aria-label="Remove" onClick={() => onRemove(message.id)}>
              <X className="sm" />
            </button>
          </li>
        ),
      )}
    </ul>
  );
}

function QueuedMessageEditor({ message, onSave, onCancel }: { message: QueuedMessage; onSave: (text: string) => Promise<void>; onCancel: () => void }) {
  const [text, setText] = useState(message.text);
  const [saving, setSaving] = useState(false);
  const canSave = !saving && !hasNothingToSend({ ...message, text });
  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    try {
      await onSave(text);
    } finally {
      setSaving(false);
    }
  };
  return (
    <li className="editing">
      <ListPlus className="sm" />
      <textarea
        className="grow"
        aria-label="Queued message"
        rows={1}
        value={text}
        autoFocus
        onFocus={(event) => event.currentTarget.setSelectionRange(event.currentTarget.value.length, event.currentTarget.value.length)}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            void save();
          } else if (event.key === 'Escape') {
            event.preventDefault();
            onCancel();
          }
        }}
      />
      <button type="button" className="primary" disabled={!canSave} onClick={() => void save()}>
        Save
      </button>
      <button type="button" onClick={onCancel}>
        Cancel
      </button>
    </li>
  );
}

interface AtLimitReset {
  label: string;
  continuesAt?: number;
  schedule: () => void;
  cancel: () => void;
}

type ShownError = Pick<Extract<TranscriptItem, { kind: 'error' }>, 'message' | 'source' | 'limitResetsAt'>;

const ERROR_TITLES: Record<ErrorSource, string> = {
  run: 'The run failed',
  start: "The run couldn't start",
  agent: 'The agent stopped',
  environment: 'The agent was cut off',
  'worktree-script': 'The worktree script failed',
  archive: "The Session couldn't be archived",
  'auto-merge': "Auto-merge didn't merge",
};

const PROVIDER_REFUSAL = /provider error|provider overloaded|rate.?limit|insufficient credits|quota exceeded|\b429\b/i;

function errorTitle({ message, source, limitResetsAt }: ShownError): string {
  if (limitResetsAt !== undefined) return 'The Subscription limit was reached';
  if ((source === undefined || source === 'run') && PROVIDER_REFUSAL.test(message)) return 'The model provider refused the run';
  return source ? ERROR_TITLES[source] : 'Something went wrong';
}

function ErrorCard({ error, onRetry, onContinue, atLimitReset }: { error: ShownError; onRetry?: () => void; onContinue?: () => void; atLimitReset?: AtLimitReset }) {
  return (
    <div className="tools">
      <div className="tool failed">
        <div className="tool-head">
          <OctagonX className="sm" />
          <span className="name grow">{errorTitle(error)}</span>
          {onRetry && (
            <button type="button" onClick={onRetry}>
              <RotateCw className="sm" />
              Retry
            </button>
          )}
          {onContinue && (
            <button type="button" onClick={onContinue}>
              <Play className="sm" />
              Continue
            </button>
          )}
          {atLimitReset && <ContinueAtLimitReset {...atLimitReset} />}
        </div>
        <div className="tool-body muted" role="alert">
          <ErrorText text={error.message} />
        </div>
      </div>
    </div>
  );
}

function ContinueAtLimitReset({ label, continuesAt, schedule, cancel }: AtLimitReset) {
  const dates = useDates();
  const now = useNow();
  if (continuesAt === undefined) {
    return (
      <button type="button" onClick={schedule}>
        <AlarmClock className="sm" />
        {label}
      </button>
    );
  }
  return (
    <>
      <span className="chip" role="status" aria-label="Continue scheduled" title={dates.full(continuesAt)}>
        <AlarmClock className="sm" />
        Continues {dates.upcoming(continuesAt, now)}
      </span>
      <button type="button" onClick={cancel}>
        <AlarmClockOff className="sm" />
        Cancel
      </button>
    </>
  );
}

function Snoozed({ session, onError }: { session: Session; onError: (message: string | undefined) => void }) {
  const api = useApi();
  const dates = useDates();
  const now = useNow();
  const until = session.snoozedUntil!;
  return (
    <>
      <span className="chip" role="status" aria-label="Snoozed" title={dates.full(until)}>
        <AlarmClock className="sm" />
        Snoozed until {dates.upcoming(until, now)}
      </span>
      <button
        className="icon-btn sm"
        type="button"
        title="Wake"
        aria-label="Wake"
        onClick={() => {
          onError(undefined);
          api.invoke('sessions.snooze', { id: session.id, until: null }).catch((e: unknown) => onError((e as Error).message));
        }}
      >
        <AlarmClockOff />
      </button>
    </>
  );
}

function shownAt(part: ShownPart): number | undefined {
  if ('quiet' in part) return part.quiet[0]!.asked.at;
  if ('needs' in part) return part.needs.at;
  return saidAt(part);
}

function saidAt(part: ConversationPart): number | undefined {
  if ('run' in part) return undefined;
  if ('work' in part) return part.work.map(saidAt).find((at) => at !== undefined);
  if ('said' in part) return part.said.find((item) => item.at !== undefined)?.at;
  return part.kind === 'user' ? part.at : undefined;
}
