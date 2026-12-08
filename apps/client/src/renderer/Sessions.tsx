import { AlarmClock, AlarmClockOff, Archive, Bot, CircleCheckBig, CirclePause, FolderOpen, FolderTree, GitBranch, GitPullRequest, ListPlus, LoaderCircle, MessageCircleQuestionMark, MessageSquareQuote, MessageSquareWarning, Navigation, OctagonX, Paperclip, Pause, Pencil, Play, RotateCw, SendHorizontal, ShieldAlert, ShieldCheck, ShieldOff, Square, SquareTerminal, TriangleAlert, X, type LucideIcon } from 'lucide-react';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type RefObject } from 'react';
import { APPROVAL_MODES, mergeRequestRef, stopsBackgroundCommands, type ApprovalMode, type Branches, type Highlight, type Commands, type ExistingBranch, type ExistingWorktree, type ForgeKind, type Issue, hasNothingToSend, modelNameIn, type ModelChoice, type NewAttachment, type QueuedMessage, type Session, type TranscriptItem, type WaitingReason } from '../shared/api';
import { goingOn } from '../shared/going-on';
import { branchName, branchNameProblem, issueBranch, suggestBranch } from '../shared/branches';
import { splitDetails, withDetails } from '../shared/errors';
import { panelsIn } from '../shared/panels';
import { ErrorText } from './ErrorText';
import { useApi, useTopic } from './api';
import { useDates } from './dates';
import { SearchPicker, type Loaded, type PickerOption } from './SearchPicker';
import { IssuePicker } from './IssuePicker';
import type { DiffComments } from './Changes';
import { highlightLine } from './HighlightsPanel';
import type { ReviewNotes } from './ReviewNotes';
import { SessionHeader, type HeaderPopover } from './SessionHeader';
import { PanelArea, PanelDropStrips, usePanels } from './Panels';
import { canRunTerminals } from './panel-kinds';
import { SessionPanelProvider, useSessionPanelStore, type PanelRequests } from './panel-context';
import { Select } from './Popover';
import { codeRightClicked, Markdown } from './Markdown';
import { useArchive, useRemovedProject } from './Archive';
import { useToast } from './Toast';
import { useDelete } from './Delete';
import { QuestionCard, TrustCard, useQuestionPanel } from './Questions';
import { ApprovalCard } from './Approvals';
import { ENDED, FeedbackCard, FeedbackInfoCard, MergeRequestEndedCard } from './FeedbackCards';
import { CompactionDivider } from './Compaction';
import { PlanCard, ThinkingBlock, ToolCard, ToolRunCard, withRuns } from './WorkCards';
import { useConversationTail } from './conversation-tail';
import { AgentOptions } from './AgentOptions';
import { primaryAgentOf, useAgentCommands, useCheckoutModels, useCheckoutPrimaryAgents, useSessionModels, useSessionPrimaryAgents } from './checkout';
import { isSnoozed } from './Snooze';
import { MessageTime, withDays } from './MessageTimes';
import { useNow } from './now';
import { ContextGauge, effortsOf, effortTaken, listedModels, ModelMarker, ModelName } from './ModelPicker';
import { AttachmentList, CommentNoteForm, Composer } from './Composer';
import { startsSubagent, SubagentCard, subagentOfCall, SubagentView } from './Subagents';
import { withNote, type PendingComment } from './diff-comments';
import { useSessionMenu } from './SessionMenu';
import { isFreeEscape } from './escape';
import { addToContextMenu, selectedText } from './ContextMenu';
import { useForgetDraft, useKeptState } from './drafts';
import { SHORTCUTS } from './shortcuts';

const NEW_SESSION_DRAFT = 'new-session';
const sessionDraft = (id: number) => `session:${id}`;

const WAITING: Record<Exclude<WaitingReason, 'unsaved-work'>, { label: string; icon: LucideIcon }> = {
  finished: { label: 'Finished', icon: CircleCheckBig },
  stopped: { label: 'Stopped', icon: Pause },
  question: { label: 'Asked a question', icon: MessageCircleQuestionMark },
  approval: { label: 'Needs approval', icon: ShieldAlert },
  stuck: { label: 'Stuck', icon: TriangleAlert },
  error: { label: 'Error', icon: OctagonX },
  interrupted: { label: 'Interrupted', icon: CirclePause },
  feedback: { label: 'Feedback', icon: MessageSquareWarning },
};

export function statusOf(session: Session): { label: string; icon: LucideIcon; className: string } {
  if (session.status === 'working') return { label: 'Working', icon: LoaderCircle, className: 'st-working' };
  if (session.status === 'archived') return { label: 'Archived', icon: Archive, className: 'st-archived' };
  const reason = session.waitingReason ?? 'finished';
  const className = `st-waiting-${reason}`;
  if (reason !== 'unsaved-work') return { ...WAITING[reason], className };
  const { label, icon } = ENDED[session.mergeRequestState === 'closed' ? 'closed' : 'merged'];
  return { label: `${label} with unsaved work`, icon, className };
}

export function StatusIcon({ session }: { session: Session }) {
  const { label, icon: Icon, className } = statusOf(session);
  const icon = <Icon className="sm" />;
  return (
    <span className={className} title={label} role="img" aria-label={label}>
      {session.status === 'working' ? <span className="spin">{icon}</span> : icon}
    </span>
  );
}

type WorkingCopyChoice = 'worktree' | 'existing' | 'checkout';

export type ExistingPick = { worktree: ExistingWorktree } | { branch: ExistingBranch };

export type NewSessionWorkingCopy = { workingCopy: 'checkout' } | { workingCopy: 'existing'; existing: ExistingPick };

function existingOptions(branches: Branches): PickerOption<ExistingPick>[] {
  return [
    ...branches.worktrees.map((worktree) => ({ ...existingKey({ worktree }), value: { worktree } })),
    ...branches.existing.map((branch) => ({ ...existingKey({ branch }), detail: 'new worktree', value: { branch } })),
  ];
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
  choice: WorkingCopyChoice,
  { existing, branch, base }: { existing?: ExistingPick; branch?: string; base?: ExistingBranch },
): Pick<Commands['sessions.create']['params'], 'workingCopy' | 'branch' | 'base' | 'existing'> {
  switch (choice) {
    case 'checkout':
      return { workingCopy: 'checkout' };
    case 'existing':
      return { workingCopy: 'worktree', ...(existing && { existing: 'worktree' in existing ? { worktree: existing.worktree.path } : { branch: existing.branch } }) };
    case 'worktree':
      return { workingCopy: 'worktree', ...(branch?.trim() && { branch }), ...(base !== undefined && { base }) };
  }
}

function filesRef(choice: WorkingCopyChoice, { existing, base }: { existing?: ExistingPick; base?: ExistingBranch }): { ref?: string } {
  if (choice === 'worktree' && base) return { ref: branchName(base) };
  if (choice === 'existing' && existing && 'branch' in existing) return { ref: branchName(existing.branch) };
  if (choice === 'existing' && existing && 'worktree' in existing && existing.worktree.branch) return { ref: existing.worktree.branch };
  return {};
}

function agentAmong(ready: string[], picked: string | undefined, defaultAgent: string | undefined): string | undefined {
  if (picked !== undefined && ready.includes(picked)) return picked;
  if (defaultAgent !== undefined && (ready.length === 0 || ready.includes(defaultAgent))) return defaultAgent;
  return ready[0];
}

export function NewSession({
  initialProjectId,
  pickIssue,
  initialWorkingCopy,
  onStarted,
  onCancel,
  onAddProject,
}: {
  initialProjectId?: number;
  pickIssue?: boolean;
  initialWorkingCopy?: NewSessionWorkingCopy;
  onStarted: (session: Session) => void;
  onCancel: () => void;
  onAddProject: () => void;
}) {
  const api = useApi();
  const projects = useTopic('projects') ?? [];
  const [projectId, setProjectId] = useState(initialProjectId);
  const chosen = projects.find((p) => p.id === projectId) ?? projects[0];
  const [pickedWorkingCopy, setPickedWorkingCopy] = useState<WorkingCopyChoice>(initialWorkingCopy?.workingCopy ?? 'worktree');
  const [pickedBase, setPickedBase] = useState<ExistingBranch>();
  const [existing, setExisting] = useState<ExistingPick | undefined>(initialWorkingCopy?.workingCopy === 'existing' ? initialWorkingCopy.existing : undefined);
  const { listed, refresh, refreshing } = useBranches(chosen?.id);
  const branches = listed && 'value' in listed ? listed.value : undefined;
  const unlisted = listed && 'error' in listed ? listed : undefined;
  const offersExisting = !branches || !!existing || existingOptions(branches).length > 0;
  const workingCopy = pickedWorkingCopy === 'existing' && !offersExisting ? 'worktree' : pickedWorkingCopy;
  const needsWorktree = workingCopy === 'existing' && !existing;
  const stale = workingCopy === 'checkout' ? undefined : branches?.fetchError;
  const base = pickedBase ?? branches?.defaultBase;
  const [draft, setDraft] = useState('');
  const [editedBranch, setEditedBranch] = useState<string>();
  const [error, setError] = useState<string>();
  const [pickedIssue, setIssue] = useState<Issue>();
  const issue = chosen?.forge.state === 'available' ? pickedIssue : undefined;
  const typedBranch = workingCopy === 'worktree' ? editedBranch?.trim() : undefined;
  const branchProblem = typedBranch ? branchNameProblem(typedBranch) : undefined;
  const branchError = branchProblem && `"${typedBranch}" can't be a branch name: ${branchProblem}`;
  const branchErrorId = useId();
  const suggested = !chosen ? '' : issue ? issueBranch(chosen.branchPrefix, issue) : draft.trim() ? suggestBranch(chosen.branchPrefix, draft) : '';
  const environments = useTopic('environments');
  const agentsOff = useTopic('settings')?.agentsOff ?? [];
  const readyAgents = (environments?.find((e) => e.id === chosen?.checkout.environmentId)?.agents ?? []).filter((a) => a.state === 'ready' && !agentsOff.includes(a.name)).map((a) => a.name);
  const [pickedAgent, setPickedAgent] = useState<string>();
  const agent = agentAmong(readyAgents, pickedAgent, agentsOff.includes(chosen?.defaultAgent ?? '') ? undefined : chosen?.defaultAgent);
  const agentName = agent ?? 'the agent';
  const defaultPick = agent !== undefined && agent === chosen?.defaultAgent ? chosen.defaultModel : undefined;
  const models = useCheckoutModels(chosen?.id, agent);
  const [pickedModel, setModel] = useState<string>();
  const [pickedEffort, setEffort] = useState<string>();
  const primaryAgents = useCheckoutPrimaryAgents(chosen?.id, agent);
  const [pickedPrimaryAgent, setPickedPrimaryAgent] = useState<{ agent: string | undefined; id: string }>();
  const primaryAgent = pickedPrimaryAgent && pickedPrimaryAgent.agent === agent ? pickedPrimaryAgent.id : undefined;
  const model = pickedModel ?? defaultPick?.model;
  const defaultEffort = pickedModel === undefined ? defaultPick?.effort : undefined;
  const effort = pickedEffort ?? defaultEffort;
  const efforts = effortsOf(models.listed, model);
  const { commands, refresh: refreshCommands } = useAgentCommands(chosen?.id, undefined, agent);
  const approvalModeDefault = useTopic('settings')?.approvalModeDefault ?? 'supervised';
  const [pickedMode, setApprovalMode] = useState<ApprovalMode>();
  const approvalMode = pickedMode ?? approvalModeDefault;
  const forgetDraft = useForgetDraft();
  const escape = useRef<() => void>(undefined);
  escape.current = () => !draft.trim() && editedBranch === undefined && onCancel();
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

  const start = async (prompt: string, attachments: NewAttachment[]) => {
    if (!chosen) return false;
    setError(undefined);
    const params = workingCopyParams(workingCopy, { existing, branch: editedBranch, base: pickedBase });
    try {
      const taken = effortTaken(models.listed, model, effort);
      const pick = { ...(model !== undefined && { model }), ...(taken !== undefined && { effort: taken }), ...(primaryAgent !== undefined && { primaryAgent }) };
      onStarted(await api.invoke('sessions.create', { projectId: chosen.id, ...params, ...(issue ? { issue } : {}), agent, ...pick, approvalMode, prompt, ...(attachments.length ? { attachments } : {}) }));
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
        <button
          type="button"
          title="Cancel (Esc)"
          onClick={() => {
            forgetDraft(NEW_SESSION_DRAFT);
            onCancel();
          }}
        >
          Cancel
        </button>
      </div>
      <div className="chat setup-chat">
        {chosen && (
          <section className="setup" aria-label="Session setup">
            <span className="setup-key">Project</span>
            <div className="setup-value">
              <Select
                variant="compact"
                label="Project"
                icon={<FolderTree className="sm" />}
                value={chosen.id}
                options={projects.map((p) => ({ value: p.id, label: p.name }))}
                onChange={(id) => {
                  setProjectId(id);
                  setEditedBranch(undefined);
                  setIssue(undefined);
                  setPickedBase(undefined);
                  setExisting(undefined);
                  setModel(undefined);
                  setEffort(undefined);
                  setPickedPrimaryAgent(undefined);
                  setError(undefined);
                  setFocusRequest((n) => n + 1);
                }}
              />
            </div>
            <span className="setup-key">Working copy</span>
            <div className="setup-value">
              <span className="seg" role="radiogroup" aria-label="Working copy">
                {workingCopyChoices(offersExisting, branches?.checkoutBranch).map((choice) => (
                  <button key={choice.value} type="button" role="radio" className={choice.value === workingCopy ? 'on' : undefined} aria-checked={choice.value === workingCopy} onClick={() => setPickedWorkingCopy(choice.value)}>
                    {choice.label}
                  </button>
                ))}
              </span>
              {workingCopy === 'existing' && (
                <SearchPicker
                  label="Worktree"
                  placeholder="Pick a worktree"
                  icon={<FolderTree className="sm" />}
                  noun="worktrees"
                  loading="Listing branches…"
                  options={branches ? { value: existingOptions(branches) } : unlisted}
                  selected={existing && existingKey(existing)}
                  onOpen={refresh}
                  onChange={setExisting}
                />
              )}
              {workingCopy === 'worktree' && (
                <SearchPicker
                  label="Branch from"
                  placeholder="Pick a branch"
                  icon={<GitBranch className="sm" />}
                  noun="branches"
                  loading="Listing branches…"
                  options={branches ? { value: branches.bases.map((branch) => ({ ...baseKey(branch), value: branch })) } : unlisted}
                  selected={base === undefined ? undefined : baseKey(base)}
                  onOpen={refresh}
                  onChange={setPickedBase}
                />
              )}
              {workingCopy === 'worktree' && (
                <label className="pick" title="Branch">
                  <GitBranch className="sm" />
                  <input
                    className="branch tech"
                    aria-label="Branch"
                    placeholder={`${chosen.branchPrefix}/…`}
                    value={editedBranch ?? suggested}
                    aria-invalid={branchError ? true : undefined}
                    aria-describedby={branchError ? branchErrorId : undefined}
                    onChange={(event) => setEditedBranch(event.target.value)}
                  />
                </label>
              )}
            </div>
            {branchError && (
              <div className="setup-note err" role="alert" id={branchErrorId}>
                <ErrorText text={branchError} />
              </div>
            )}
            {stale && (
              <div className="setup-note muted" role="status" title={splitDetails(stale).message}>
                <ErrorText text={withDetails("Couldn't refresh origin, using what's here.", splitDetails(stale).details)}>
                  <button type="button" className="link" disabled={refreshing} onClick={refresh}>
                    Retry
                  </button>
                </ErrorText>
              </div>
            )}
            {chosen.forge.state !== 'unknown' && (
              <>
                <span className="setup-key">Issue</span>
                <div className="setup-value">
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
        )}
        {projects.length === 0 && (
          <div className="empty">
            Add a Project before starting a Session.
            <button className="primary" type="button" onClick={onAddProject}>
              <FolderOpen className="sm" />
              {SHORTCUTS.addProject.label}
            </button>
          </div>
        )}
      </div>
      {chosen && (
        <Composer
          agent={agentName}
          placeholder={needsWorktree ? 'Pick the worktree to work in first.' : `Tell ${agentName} what to do…`}
          tips={!needsWorktree}
          focusRequest={focusRequest}
          onSend={start}
          onDraftChange={setDraft}
          draftKey={NEW_SESSION_DRAFT}
          loadFiles={() => api.invoke('projects.files', { id: chosen.id, ...filesRef(workingCopy, { existing, base }) })}
          loadSubagentTypes={(fresh) => api.invoke('projects.subagentTypes', { id: chosen.id, ...(agent !== undefined && { agent }), fresh })}
          commands={commands}
          refreshCommands={refreshCommands}
          canSendEmpty={!!issue}
          disabled={needsWorktree}
          held={!!branchError}
          remarks={
            error && (
              <div className="err" role="alert">
                <ErrorText text={error} />
              </div>
            )
          }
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
                }}
                onEffort={setEffort}
              />
              <Select<ApprovalMode>
                variant="compact"
                label="Approvals"
                icon={approvalMode === 'full' ? <ShieldOff className="sm" /> : <ShieldCheck className="sm" />}
                className={approvalMode === 'full' ? 'full-access' : undefined}
                value={approvalMode}
                options={(Object.keys(APPROVAL_MODES) as ApprovalMode[]).map((mode) => ({ value: mode, label: APPROVAL_MODES[mode].label }))}
                onChange={setApprovalMode}
              />
            </>
          }
        />
      )}
    </main>
  );
}

function workingCopyChoices(offersExisting: boolean, checkoutBranch: string | undefined): { value: WorkingCopyChoice; label: string }[] {
  return [
    { value: 'worktree', label: 'New worktree' },
    ...(offersExisting ? [{ value: 'existing' as const, label: 'Existing worktree' }] : []),
    { value: 'checkout', label: checkoutBranch ? `Stay on ${checkoutBranch}` : 'Stay on current branch' },
  ];
}

function useBranches(projectId: number | undefined): { listed: Loaded<Branches>; refresh: () => void; refreshing: boolean } {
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
  }, [api, projectId, generation]);
  const refresh = useCallback(() => setGeneration((n) => n + 1), []);
  const shown = listed && listed.projectId === projectId ? listed : undefined;
  return { listed: shown?.result, refresh, refreshing: !!shown && shown.generation !== generation };
}

const AT_FOOT_PX = 8;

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
  | 'sessionDetails'
  | 'toggleTerminal';

export function SessionView({
  session,
  replyRequest = 0,
  turnRequest,
  command,
  onCommandDone,
  onRetryableChange,
}: {
  session: Session;
  replyRequest?: number;
  turnRequest?: { itemId: number };
  command?: SessionCommand;
  onCommandDone?: () => void;
  onRetryableChange?: (retryable: boolean) => void;
}) {
  const api = useApi();
  const items = useTopic('transcript', { sessionId: session.id }) ?? [];
  const subagents = useTopic('subagents', { sessionId: session.id }) ?? [];
  const [viewing, setViewing] = useState<string>();
  useEffect(() => setViewing(undefined), [session.id]);
  const viewed = viewing === undefined ? undefined : subagents.find((s) => s.id === viewing);
  const project = useTopic('projects')?.find((p) => p.id === session.projectId);
  const { commands, refresh: refreshCommands } = useAgentCommands(project?.id, session.agentCommands, session.agent);
  const removedProject = useRemovedProject(session.projectId);
  const readOnly = session.status === 'archived' && !project;
  const [error, setError] = useState<string>();
  const [popover, setPopover] = useState<HeaderPopover>();
  const runsTerminals = canRunTerminals(session);
  const terminals = useTopic('terminals', { sessionId: session.id });
  const panels = usePanels(session.id);
  const { side, dock } = panels.state;
  const sideShown = panels.sideShown;
  const hasDock = runsTerminals || panelsIn(dock).length > 0;
  const archiver = useArchive();
  const deleter = useDelete();
  const toast = useToast();
  const actionFailed = (message: string | undefined) => {
    if (message !== undefined) toast.show({ message, failed: true });
  };
  const conversation = useRef<HTMLDivElement>(null);
  const focusAsked = () => {
    const main = conversation.current?.closest('main');
    (main?.querySelector<HTMLElement>('.ask-panel[data-asked]') ?? main?.querySelector<HTMLElement>('[data-asked]') ?? conversation.current)?.focus();
  };
  const menu = useSessionMenu(session, actionFailed);
  const status = statusOf(session);
  const working = session.status === 'working';
  const agentWorking = working && !session.backgroundOnly;
  const stopSubagent = session.canStopSubagents ? (subagentId: string) => void runCommand(() => api.invoke('sessions.stopSubagent', { id: session.id, subagentId })) : undefined;
  const unshownError = session.waitingReason === 'error' && session.error && !items.some((i) => i.kind === 'error') ? session.error : undefined;
  const environment = useTopic('environments')?.find((e) => e.id === project?.checkout.environmentId);
  const starting = working && (environment?.state === 'idle' || environment?.state === 'starting' || environment?.state === 'disconnected');
  const going = goingOn(session, items);
  const retryable = going === 'retry';
  const firstAsked = session.status === 'waiting' ? items.find((i) => (i.kind === 'question' || i.kind === 'trust' || i.kind === 'approval') && i.state === 'asked') : undefined;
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
  const { panel, freeAnswer, stepKey } = useQuestionPanel(
    firstAsked?.kind === 'question' ? firstAsked : undefined,
    (itemId, answer) => api.invoke('sessions.answer', { id: session.id, itemId, answer }),
    hasTyped,
  );

  useEffect(() => {
    if (!command) return;
    onCommandDone?.();
    setError(undefined);
    const { id } = session;
    const runs: Record<SessionCommand, () => Promise<void>> = {
      archive: () => archiver.archive(session),
      reopen: () => api.invoke('sessions.unarchive', { id }),
      delete: async () => deleter.delete(session),
      openMergeRequest: () => api.invoke('links.open', { url: session.mergeRequest!.url }),
      requestMergeRequest: () => api.invoke('sessions.requestMergeRequest', { id }),
      linkMergeRequest: async () => showMergeRequest('link'),
      toggleMergeRequest: async () => panels.toggle('merge-request'),
      openInEditor: () => api.invoke('sessions.openInEditor', { id }),
      openInTerminal: () => api.invoke('sessions.openInTerminal', { id }),
      retry: () => (retryable ? api.invoke('sessions.retry', { id }) : Promise.resolve()),
      markUnread: async () => {
        if (!(await api.invoke('sessions.setUnread', { id, unread: true }))) return;
        toast.show({ message: `Marked “${session.title}” unread`, undo: () => api.invoke('sessions.setUnread', { id, unread: false }) });
      },
      snooze: async () => setPopover({ kind: 'snooze' }),
      wake: () => api.invoke('sessions.snooze', { id, until: null }),
      rename: async () => setPopover({ kind: 'rename' }),
      toggleSideArea: async () => panels.toggleArea('side'),
      toggleChanges: async () => panels.toggle('changes'),
      reviewChanges: async () => panels.toggleReview('changes'),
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

  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView?.({ block: 'end' });
  }, [items]);
  const atFoot = useRef(true);
  const tail = useConversationTail(items, conversation);
  const shownTurnRequest = useRef<{ itemId: number }>(undefined);
  useEffect(() => {
    if (!turnRequest || turnRequest === shownTurnRequest.current || !items.length) return;
    shownTurnRequest.current = turnRequest;
    tail.showTurn(turnRequest.itemId);
  }, [turnRequest, items]);
  const scrolled = () => {
    const chat = conversation.current;
    if (chat) atFoot.current = chat.scrollHeight - chat.scrollTop - chat.clientHeight <= (parseFloat(getComputedStyle(chat).paddingBottom) || 0) + AT_FOOT_PX;
  };
  const queued = session.queue?.map((m) => m.id).join() ?? '';
  useLayoutEffect(() => {
    const chat = conversation.current;
    if (chat && atFoot.current) chat.scrollTop = chat.scrollHeight - chat.clientHeight;
  }, [queued]);

  useEffect(() => {
    if (session.unread) api.invoke('sessions.setUnread', { id: session.id, unread: false }).catch(() => {});
  }, [session.id, session.updatedAt]);

  const [pending, setPending] = useKeptState<PendingComment[]>(sessionDraft(session.id), 'comments', []);
  const comments = useMemo(() => pending.map((p) => p.comment), [pending]);
  const send = async (prompt: string, attachments: NewAttachment[]) => {
    setError(undefined);
    try {
      if (freeAnswer) return await freeAnswer.send(prompt);
      await api.invoke('sessions.send', { id: session.id, prompt, ...(attachments.length ? { attachments } : {}), ...(comments.length ? { comments } : {}) });
      setPending([]);
      tail.followFoot();
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    }
  };

  const composerSituation = (): string | undefined => {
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
  const offeredOn = (item: TranscriptItem) => (item === items.at(-1) ? going : undefined);

  const composerDisabled = readOnly || (asked && !freeAnswer) || !!session.worktreeMissing;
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

  const showTurn = (itemId: number) => {
    if (panels.drawer) panels.closeDrawer();
    tail.showTurn(itemId);
  };
  const askAboutHighlight = (highlight: Highlight) =>
    setPending((list) => [...list, { comment: { quote: highlightLine(highlight), note: 'Can you look into this?' } }]);
  const panelContext = useSessionPanelStore({ diffComments, reviewNotes, showTurn, askAboutHighlight: composerDisabled || freeAnswer ? undefined : askAboutHighlight }, panels.show);
  const showFile = (path: string) => panelContext.show('changes', path);
  const showMergeRequest = (to?: PanelRequests['merge-request']) => panelContext.show('merge-request', to);

  const conversationParts = withRuns(
    turnParts(tail.shown),
    (part) => (!('said' in part) && part.kind === 'tool' && !startsSubagent(part, subagents) ? part : undefined),
    (part) => ('said' in part && part.said.every((s) => s.kind === 'thinking') ? (part.said as Array<Extract<Said, { kind: 'thinking' }>>) : undefined),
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
        status={{ ...status, icon: working ? <span className="spin">{statusIcon}</span> : statusIcon }}
        flags={isSnoozed(session) && <Snoozed session={session} onError={actionFailed} />}
        popover={popover}
        onPopover={setPopover}
        side={{ shown: sideShown, onToggle: () => panels.toggleArea('side') }}
        dock={hasDock ? { shown: dock.open, onToggle: () => panels.toggleArea('dock') } : undefined}
        menu={menu}
        onShowChanges={() => panels.show('changes')}
        onShowMergeRequest={showMergeRequest}
        onShowIssue={() => panels.show('issue')}
        onOpenSubagent={setViewing}
        onError={actionFailed}
      >
        {archiver.dialog}
        {deleter.dialog}
        {menu.dialogs}
      </SessionHeader>
      <div className={panels.review ? 'session-body reviewing' : 'session-body'}>
        <div className="convo">
          {viewed ? (
            <SubagentView
              session={session}
              subagent={viewed}
              subagents={subagents}
              asking={items.find((i): i is Extract<TranscriptItem, { kind: 'question' | 'approval' }> => (i.kind === 'question' || i.kind === 'approval') && i.state === 'asked' && i.subagent?.id === viewed.id)}
              onOpen={setViewing}
              onBack={setViewing}
              onStop={stopSubagent}
            />
          ) : (
          <>
          <div ref={conversation} className="chat" role="log" aria-label="Conversation" tabIndex={-1} onScroll={scrolled} onContextMenu={commentOnConversation}>
            {tail.hasEarlier && <EarlierTurns conversation={conversation} showingFrom={tail.shown[0]?.id} onShow={tail.showEarlier} />}
            {withDays(conversationParts, saidAt, (item, at, parts) =>
              'run' in item ? (
                <ToolRunCard key={item.run[0]!.id} run={item.run} live={working && at === parts.length - 1} />
              ) : 'said' in item ? (
                <AgentWords key={item.said[0]!.id} agent={item.said.find((i) => i.primaryAgent)?.primaryAgent ?? session.agent} said={item.said} at={saidAt(item)} model={item.said.find((i) => i.model)?.model} models={offeredModels} />
              ) : item.kind === 'user' ? (
                <div key={item.id} className="msg user" data-item-id={item.id}>
                  <div className="body">
                    <div className="bubble">
                      {item.text && <Markdown text={item.text} flavour="user" />}
                      {item.attachments && <AttachmentList attachments={item.attachments} />}
                    </div>
                    <MessageTime at={item.at} />
                  </div>
                </div>
              ) : item.kind === 'tool' ? (
                startsSubagent(item, subagents) ? (
                  <SubagentCard
                    key={item.id}
                    subagent={subagentOfCall(item, subagents)!}
                    sessionModel={session.model ?? agentConfig?.model}
                    models={offeredModels}
                    onOpen={() => setViewing(subagentOfCall(item, subagents)!.id)}
                    onStop={stopSubagent && (() => stopSubagent(subagentOfCall(item, subagents)!.id))}
                  />
                ) : (
                  <ToolCard key={item.id} item={item} />
                )
              ) : item.kind === 'plan' ? (
                <PlanCard key={item.id} item={item} />
              ) : item.kind === 'compaction' ? (
                <CompactionDivider key={item.id} item={item} />
              ) : item.kind === 'question' ? (
                item.id !== firstAsked?.id && <QuestionCard key={item.id} item={item} />
              ) : item.kind === 'approval' ? (
                <ApprovalCard key={item.id} item={item} onDecide={(decision, message) => api.invoke('sessions.approve', { id: session.id, itemId: item.id, decision, ...(message ? { message } : {}) })} />
              ) : item.kind === 'trust' ? (
                <TrustCard key={item.id} item={item} project={project?.name} onTrust={(trusted) => api.invoke('sessions.trust', { id: session.id, itemId: item.id, trusted })} />
              ) : item.kind === 'interruption' ? (
                <Interruption key={item.id} item={item} onContinue={offeredOn(item) === 'continue' ? goOn : undefined} />
              ) : item.kind === 'model' ? (
                <ModelMarker key={item.id} item={item} models={offeredModels} />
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
                  onShowPlace={showFile}
                />
              ) : item.kind === 'feedback-info' ? (
                <FeedbackInfoCard key={item.id} item={item} onOpen={() => openLink(item.url)} />
              ) : item.kind === 'merge-request-ended' ? (
                <MergeRequestEndedCard key={item.id} item={item} forge={project?.forge.kind} onOpen={() => openLink(item.url)} />
              ) : (
                <ErrorCard key={item.id} message={item.message} onRetry={offeredOn(item) === 'retry' ? retry : undefined} onContinue={offeredOn(item) === 'continue' ? goOn : undefined} />
              ),
            )}
            {unshownError && <ErrorCard message={unshownError} />}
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
            {error && (
              <div className="err" role="alert">
                <ErrorText text={error} />
              </div>
            )}
            <div ref={end} />
          </div>
          <Composer
            agent={session.agent}
            agentPicker={primaryAgent === undefined ? undefined : null}
            placeholder={situation ?? (session.status === 'archived' ? 'Reply to reopen this Session…' : `Reply to ${session.agent}…`)}
            tips={situation === undefined}
            disabled={composerDisabled}
            dock={panel}
            clearKey={stepKey}
            onDraftChange={(draft) => setHasTyped(draft.trim() !== '')}
            focusRequest={replyRequest}
            onSend={send}
            canAttach={!freeAnswer}
            loadFiles={readOnly || session.worktreeMissing ? undefined : () => api.invoke('sessions.files', { id: session.id })}
            loadSubagentTypes={(fresh) => api.invoke('sessions.subagentTypes', { id: session.id, fresh })}
            commands={commands}
            refreshCommands={refreshCommands}
            comments={freeAnswer ? undefined : comments}
            onRemoveComment={removeComment}
            onEditComment={(index, note) => setPending((list) => list.map((p, i) => (i === index ? withNote(p, note) : p)))}
            onEscape={() => conversation.current?.focus()}
            onDisabledWithFocus={focusAsked}
            draftKey={sessionDraft(session.id)}
            queueing={agentWorking}
            tools={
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
            }
            gauge={session.context && <ContextGauge context={session.context} />}
            onStop={agentWorking || stopsBackgroundCommands(session) ? () => void runCommand(() => api.invoke('sessions.stop', { id: session.id })) : undefined}
            stopLabel={agentWorking ? undefined : 'Stop the Background commands'}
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
        {panels.ready && (sideShown || panels.review) && (
          <PanelArea area="side" session={session} project={project} terminals={terminals} control={panels} onError={actionFailed} />
        )}
        {panels.ready && <PanelDropStrips control={panels} shown={{ side: sideShown || !!panels.review, dock: hasDock && dock.open }} />}
      </div>
      {panels.ready && hasDock && dock.open && (
        <PanelArea area="dock" session={session} project={project} terminals={terminals} control={panels} onError={actionFailed} />
      )}
    </main>
    </SessionPanelProvider>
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
            <span className="grow ellipsis" title={message.text}>
              {message.text}
            </span>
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
  const canSave = !saving && !hasNothingToSend({ text, attachments: message.attachments });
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

function ErrorCard({ message, onRetry, onContinue }: { message: string; onRetry?: () => void; onContinue?: () => void }) {
  return (
    <div className="tools">
      <div className="tool failed">
        <div className="tool-head">
          <OctagonX className="sm" />
          <span className="name">error</span>
          <div className="grow" role="alert">
            <ErrorText text={message} />
          </div>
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
        </div>
      </div>
    </div>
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

type Said = Extract<TranscriptItem, { kind: 'agent' | 'thinking' }>;

function turnParts(items: TranscriptItem[]): Array<Exclude<TranscriptItem, Said> | { said: Said[] }> {
  const parts: Array<Exclude<TranscriptItem, Said> | { said: Said[] }> = [];
  for (const item of items) {
    if (item.kind !== 'agent' && item.kind !== 'thinking') {
      parts.push(item);
      continue;
    }
    const last = parts.at(-1);
    const joins = last && 'said' in last && last.said[0]!.model === item.model && !(item.kind === 'thinking' && last.said.at(-1)!.kind === 'agent');
    if (joins) last.said.push(item);
    else parts.push({ said: [item] });
  }
  return parts;
}

function saidAt(part: ReturnType<typeof turnParts>[number] | { run: unknown }): number | undefined {
  if ('run' in part) return undefined;
  if ('said' in part) return part.said.find((item) => item.at !== undefined)?.at;
  return part.kind === 'user' ? part.at : undefined;
}

function AgentWords({ agent, said, at, model, models }: { agent: string; said: Said[]; at: number | undefined; model: string | undefined; models: readonly ModelChoice[] | undefined }) {
  return (
    <div className="msg agent">
      <div className="who">
        <Bot />
      </div>
      <div className="body">
        <div className="name">
          {agent}
          {model && (
            <>
              {' · '}
              <ModelName id={model} name={modelNameIn(models, model)} />
            </>
          )}
          {at !== undefined && (
            <>
              {' · '}
              <MessageTime at={at} />
            </>
          )}
        </div>
        {said.map((item) =>
          item.kind === 'thinking' ? (
            <ThinkingBlock key={item.id} item={item} />
          ) : (
            <div key={item.id} className="bubble">
              <Markdown text={item.text} />
            </div>
          ),
        )}
      </div>
    </div>
  );
}
