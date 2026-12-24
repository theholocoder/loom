import {
  AlarmClock,
  AlarmClockOff,
  Archive,
  ArchiveRestore,
  ArrowLeftToLine,
  ArrowRightToLine,
  CalendarClock,
  ChartColumn,
  ChevronDown,
  CircleDot,
  CircleFadingArrowUp,
  CodeXml,
  ExternalLink,
  FileDiff,
  FolderGit2,
  FolderOpen,
  GitPullRequest,
  GitPullRequestArrow,
  GitPullRequestCreate,
  Info,
  Keyboard,
  Link,
  ListTree,
  Mail,
  Maximize2,
  MessageSquarePlus,
  MessageSquareText,
  Palette,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRight,
  Pencil,
  Plus,
  Reply,
  RotateCw,
  Search,
  Settings as SettingsIcon,
  SquareTerminal,
  Trash2,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent } from 'react';
import { forgeName, mergeRequestRef, usesGit, type Project, type Session } from '../shared/api';
import { MATCH_SYSTEM_LABEL, THEMES, type Theme, type ThemeChoice } from '../shared/appearance';
import { isTyping } from './escape';
import { isUnderOverlay } from './modal-focus';
import { useApi, useTopic } from './api';
import { useUpdatedToast } from './release-notes';
import { useAppearance } from './appearance';
import { DatesProvider } from './dates';
import { CommandPalette, type PaletteAction } from './CommandPalette';
import { DatabaseProblem } from './DatabaseProblem';
import { FeedbackDialog } from './Feedback';
import { inboxCount, inboxOrder, InboxList, isShownInInbox, placedWhereItWas, projectOf, sidebarOrder, useProjectsWithRemoved, type SidebarCommand } from './Inbox';
import { LeavingSessionProvider, useLeavingSessionStore } from './LeavingSession';
import { groupKeyOf } from './my-forge-items';
import { FoldedGroupsProvider, useFoldedGroupsStore } from './ProjectGroup';
import { Logo } from './Logo';
import { Popover } from './Popover';
import { PageWindow, type Page } from './PageWindow';
import { MyIssues } from './MyIssues';
import { MyMergeRequests } from './MyMergeRequests';
import { ProjectPicker } from './ProjectPicker';
import { Dashboard } from './Dashboard';
import { couldNotStart, OpenScheduleContext, Schedules } from './Schedules';
import { Projects, useProjectAdder } from './Projects';
import { DraftsProvider } from './drafts';
import { NewSession, SessionView, useCloneDrafts, useForkDraft, useNewSessionDraft, useSetupDraftsCleanup, type NewSessionChoices, type NewSessionRestore, type NewSessionWorkingCopy, type SessionCommand } from './Sessions';
import type { MessageFork } from './Fork';
import { RailSessions } from './RailSessions';
import { useReplaceDraft } from './ReplaceDraft';
import { awaitsAnswer, canMarkUnread, NewSessionContext } from './SessionMenu';
import { openable } from './SessionDetails';
import { CloneView, useClones, useStartedClones } from './Clones';
import { ContextMenuHost } from './ContextMenu';
import { GIT_PAGE_ID, MACHINES_PAGE_ID, Settings } from './Settings';
import { useLeftoverNotice } from './LeftoverWorktrees';
import { useAgentRecoveredToasts } from './AgentRecovery';
import { useCleanupNotice } from './Archive';
import { useNestedSessionToasts } from './NestedSessions';
import { MachinesToUpdate, runsHere, useMachineFilter } from './machines';
import { useSessionPlaces } from './session-places';
import { groupIdOf, onePerGroup, sameProject, useShownProjects, type ShownProject } from './shown-projects';
import { canSnooze, isSnoozed } from './Snooze';
import { ShortcutHelp } from './ShortcutHelp';
import { BindingsProvider, isTerminalShortcut, matchesShortcut, shortcutLabel, SHORTCUTS, typingGuard, useBindings, type Bindings, type ShortcutName } from './shortcuts';
import { sidebarSessionId } from './sidebar-keys';
import { ToastHost, useToast } from './Toast';
import { SquashMergesProvider, useSquashMergeStore } from './squash-merges';
import { Welcome } from './Welcome';
import { WindowProblem } from './WindowProblem';
import { AddProjectContext, type AddProject } from './AddProject';
import { ResizeEdge } from './ResizeEdge';
import { useInbox, useInboxFold, useWindowSize, WindowLayoutProvider } from './WindowLayout';
import { toggledInbox, windowLayout } from '../shared/window';

type View = 'session' | 'new-session' | 'clone';

export function App({ systemLocale }: { systemLocale?: string } = {}) {
  const database = useTopic('database');
  if (!database) return null;
  if (database.state === 'damaged') return <DatabaseProblem status={database} />;
  return (
    <BindingsProvider>
      <DatesProvider systemLocale={systemLocale}>
        <ToastHost>
          <DraftsProvider>
            <WindowProblem>
              <Workspace />
            </WindowProblem>
          </DraftsProvider>
        </ToastHost>
      </DatesProvider>
    </BindingsProvider>
  );
}

interface OpenPage {
  name: Page;
  settingsPage?: string;
  scheduleId?: number;
  returnFocus: HTMLElement | null;
}

interface NewSessionStart {
  projectId?: number;
  onItsMachine?: boolean;
  fromIssue?: boolean;
  workingCopy?: NewSessionWorkingCopy;
  restore?: NewSessionRestore;
  prompt?: string;
}

interface NewSessionForm extends NewSessionStart {
  from: { view: View; page?: OpenPage };
  generation: number;
  revisits: number;
}

function Workspace() {
  useAppearance();
  const api = useApi();
  const [view, setView] = useState<View>('session');
  const [page, setPage] = useState<OpenPage>();
  useEffect(() => {
    const check = () => {
      api.invoke('sessions.check').catch((error: unknown) => console.error('session check failed:', error));
    };
    window.addEventListener('focus', check);
    return () => window.removeEventListener('focus', check);
  }, [api]);
  const adder = useProjectAdder();
  const toast = useToast();
  const loadedSessions = useTopic('sessions');
  const sessions = loadedSessions ?? [];
  const sessionsNow = useRef(sessions);
  sessionsNow.current = sessions;
  useSetupDraftsCleanup(sessions);
  const loadedProjects = useShownProjects();
  const projects = loadedProjects ?? [];
  const places = useSessionPlaces();
  const projectsWithRemoved = useProjectsWithRemoved(projects);
  const settings = useTopic('settings');
  const groupByProject = settings?.groupByProject ?? false;
  const foldedGroups = useFoldedGroupsStore();
  const machineFilter = useMachineFilter();
  const [selectedId, setSelectedId] = useState<number>();
  const [reopening, setReopening] = useState(true);
  const [awaitedId, setAwaitedId] = useState<number>();
  if (reopening && loadedSessions && loadedProjects && settings) {
    setReopening(false);
    const last = loadedSessions.find((s) => s.id === settings.lastSession);
    if (last && loadedProjects.some((p) => p.id === last.projectId)) setSelectedId(last.id);
    else if (settings.lastSession !== undefined && !runsHere({ id: settings.lastSession })) setAwaitedId(settings.lastSession);
  }
  if (awaitedId !== undefined) {
    const awaited = sessions.find((s) => s.id === awaitedId);
    if (selectedId !== undefined || view !== 'session') setAwaitedId(undefined);
    else if (awaited) setSelectedId(awaited.id);
  }
  const [replyRequest, setReplyRequest] = useState(0);
  const [turnRequest, setTurnRequest] = useState<{ itemId: number }>();
  const [command, setCommand] = useState<SessionCommand>();
  const [sidebarCommand, setSidebarCommand] = useState<SidebarCommand>();
  const [retryable, setRetryable] = useState(false);
  const [newSession, setNewSession] = useState<NewSessionForm>({ from: { view: 'session' }, generation: 0, revisits: 0 });
  const [pickingForIssue, setPickingForIssue] = useState<{ returnFocus: HTMLElement | null }>();
  const [palette, setPalette] = useState<{ returnFocus: HTMLElement | null }>();
  const [help, setHelp] = useState<{ returnFocus: HTMLElement | null }>();
  const [feedback, setFeedback] = useState<{ returnFocus: HTMLElement | null }>();
  const openFeedback = (returnFocus: HTMLElement | null) => setFeedback({ returnFocus });
  const selected = sessions.find((s) => s.id === selectedId);
  const behind = view === 'session' ? selected : undefined;
  const shown = page ? undefined : behind;
  const openPage = (name: Page, settingsPage?: string) => setPage((open) => ({ name, settingsPage, returnFocus: open ? open.returnFocus : focusedElement() }));
  const openSchedule = (scheduleId: number) => setPage((open) => ({ name: 'schedules', scheduleId, returnFocus: open ? open.returnFocus : focusedElement() }));
  useLeftoverNotice(() => openPage('settings', GIT_PAGE_ID));
  const closePage = () => {
    if (page?.returnFocus?.isConnected) page.returnFocus.focus();
    setPage(undefined);
  };
  const replaceSelected = (session: Session | undefined) => {
    if (session?.id !== selectedId) setReplyRequest(0);
    setSelectedId(session?.id);
    setTurnRequest(undefined);
    setCommand(undefined);
    if (!session) return;
    const now = sessionsNow.current.find((s) => s.id === session.id);
    if (now && isShownInInbox(now)) foldedGroups.setFolded('inbox', groupKeyOf(projectOf(session.projectId, projectsWithRemoved)), false);
  };
  const select = (session: Session) => {
    replaceSelected(session);
    setView('session');
    setPage(undefined);
  };
  const leavingSession = useLeavingSessionStore({
    selectedId,
    shownId: shown?.id,
    find: (id) => sessionsNow.current.find((s) => s.id === id),
    lists: (when) => sidebarOrder(when === 'before' ? machineFilter.shown(sessionsNow.current).map(placedWhereItWas) : machineFilter.shown(sessionsNow.current), projectsWithRemoved, groupByProject),
    replace: replaceSelected,
    select: (id) => {
      const session = sessionsNow.current.find((s) => s.id === id);
      if (session) select(session);
    },
  });
  useCleanupNotice(select);
  useNestedSessionToasts(select);
  useAgentRecoveredToasts(select);
  useUpdatedToast();
  const squashMerges = useSquashMergeStore(select);
  const reply = (session: Session) => {
    select(session);
    setReplyRequest((n) => n + 1);
  };
  const openNewSession = (start: NewSessionStart) => {
    setNewSession((n) => ({ ...start, from: view === 'new-session' ? n.from : { view, page }, generation: n.generation + 1, revisits: 0 }));
    setView('new-session');
    setPage(undefined);
  };
  const [cloneId, setCloneId] = useState<string>();
  const shownClone = useClones().find(({ id }) => id === cloneId);
  const cloneDrafts = useCloneDrafts();
  const openClone = (id: string) => {
    setCloneId(id);
    setView('clone');
    setPage(undefined);
  };
  useStartedClones(view === 'clone' ? cloneId : undefined, (clone, shown) => {
    const { sessionId } = clone;
    cloneDrafts.started(clone);
    const show = () => {
      const session = sessionsNow.current.find(({ id }) => id === sessionId);
      replaceSelected(session);
      if (!session) setAwaitedId(sessionId);
      setView('session');
    };
    const open = () => {
      show();
      setPage(undefined);
    };
    if (shown) show();
    if (!shown || page) toast.show({ message: 'The clone is done, and its Session started.', action: { label: 'Open', run: open }, background: true });
  });
  const draft = useNewSessionDraft();
  const replacing = useReplaceDraft();
  const draftFork = useForkDraft();
  const forkMessage = async (fork: MessageFork) => {
    const { restore, fill } = await draftFork(fork);
    const open = () => {
      fill();
      openNewSession({ projectId: fork.session.projectId, onItsMachine: true, restore });
    };
    if (draft.held()) replacing.ask('Forking this message', open);
    else open();
  };
  const startNewSession = (start: NewSessionStart) => {
    const held = draft.held();
    if (held && opensOnDraft(start, held.choices, projects)) return openNewSession(start);
    const open = () => {
      draft.take();
      if (start.prompt !== undefined && start.restore?.choices) draft.fill(start.prompt, start.restore.choices);
      openNewSession(start);
    };
    if (held) replacing.ask('Starting another Session', open);
    else open();
  };
  const startNewSessionOn = (projectId: number, workingCopy: NewSessionWorkingCopy) => startNewSession({ projectId, onItsMachine: true, workingCopy });
  const currentProject = currentProjectId(selected, sessions, projects);
  const openNewSessionForm = () => {
    if (view === 'new-session') {
      setPage(undefined);
      setNewSession((n) => ({ ...n, revisits: n.revisits + 1 }));
    } else openNewSession({ projectId: currentProject });
  };
  const leaveNewSession = () => {
    setView(newSession.from.view === 'clone' && !shownClone ? 'session' : newSession.from.view);
    setPage((open) => open ?? newSession.from.page);
  };
  const putDraftBack = (parts: ReadonlyMap<string, unknown>, inForm: boolean) => {
    const putBack = () => {
      draft.putBack(parts);
      if (inForm || view === 'new-session') openNewSession({ projectId: currentProject });
    };
    if (draft.held()) replacing.ask('Bringing back the one you discarded', putBack, () => offerDraftBack(parts, inForm));
    else putBack();
  };
  const offerDraftBack = (parts: ReadonlyMap<string, unknown>, inForm: boolean) => toast.show({ message: 'Draft discarded', undo: async () => latest.current.putDraftBack(parts, inForm) });
  const discardNewSessionDraft = () => {
    const held = draft.held();
    const discarded = draft.take();
    const inForm = view === 'new-session' && !page;
    if (view === 'new-session') leaveNewSession();
    if (held && discarded) offerDraftBack(discarded, inForm);
  };
  const openAddProject: AddProject = (onAdded) => {
    openPage('projects');
    void adder.link(
      onAdded &&
        (({ project, restored }) => {
          setPage(undefined);
          toast.show({ message: `${restored ? 'Restored' : 'Added'} ${project.name}.` });
          onAdded(project);
        }),
    );
  };
  const addProject = () => openAddProject();
  const forgeProjects = onePerGroup(projects).filter((p) => places.startFrom(p, { forIssue: true }).project.forge.state === 'available');
  const inbox = useInbox();
  const windowSize = useWindowSize();
  const [sideShown, setSideShown] = useState(false);
  const layout = { ...windowLayout(windowSize.width, inbox.value, sideShown), height: windowSize.height, setSideShown };
  const showsSession = !!behind;
  useLayoutEffect(() => {
    if (!showsSession) setSideShown(false);
  }, [showsSession]);
  const { inboxList, showInbox, railFocus } = useInboxFold(layout.inboxOpen);
  const toggleInbox = () => inbox.setOpen(toggledInbox(layout));

  const inSidebar = machineFilter.shown(sessions);
  const waiting = inboxOrder(inSidebar, projectsWithRemoved, groupByProject);
  const inInbox = inboxCount(inSidebar);
  const bindings = useBindings();
  const actions = paletteActions({
    bindings,
    projects,
    forgeProjects,
    session: shown,
    nextWaiting: stepWaiting(waiting, shown, 1),
    previousWaiting: stepWaiting(waiting, shown, -1),
    retryable,
    reply,
    newSession: openNewSessionForm,
    newSessionFromIssue: (returnFocus) => setPickingForIssue({ returnFocus }),
    addProject,
    select,
    command: setCommand,
    setTheme: (theme) => {
      api.invoke('settings.set', { theme }).catch((error: unknown) => console.error('theme change failed:', error));
    },
    openPage,
    showHelp: (returnFocus) => setHelp({ returnFocus }),
    sendFeedback: openFeedback,
    toggleInbox,
  });

  const openPalette = () => setPalette({ returnFocus: focusedElement() });
  const closePalette = () => {
    palette?.returnFocus?.focus();
    setPalette(undefined);
  };
  const closeHelp = () => {
    help?.returnFocus?.focus();
    setHelp(undefined);
  };
  const latest = useRef({ palette, openPalette, closePalette, help, closeHelp, actions, waiting, select, bindings, putDraftBack });
  latest.current = { palette, openPalette, closePalette, help, closeHelp, actions, waiting, select, bindings, putDraftBack };
  const shownId = shown?.id ?? null;
  useEffect(() => {
    api.invoke('window.showing', { sessionId: shownId }).catch((error: unknown) => console.error('telling main the Session shown failed:', error));
  }, [api, shownId]);
  const lastClick = useRef<number>(undefined);
  useEffect(
    () =>
      api.subscribe('openSession', (request) => {
        const seen = lastClick.current;
        lastClick.current = request?.click ?? 0;
        if (seen === undefined || !request || request.click === seen) return;
        const session = sessionsNow.current.find((s) => s.id === request.sessionId);
        if (!session) return;
        setPalette(undefined);
        setHelp(undefined);
        latest.current.select(session);
      }),
    [api],
  );
  useEffect(() => {
    const typing = typingGuard();
    const onPointerDown = () => typing.reset();
    const onKeyDown = (event: KeyboardEvent) => {
      const { palette, openPalette, closePalette, help, closeHelp, actions, waiting, select, bindings } = latest.current;
      if (event.target instanceof Element && event.target.closest('.terminal-screen') && !isTerminalShortcut(event, bindings)) return;
      if (isTyping(event.target)) typing.typed(event);
      const ctrl = event.ctrlKey || event.metaKey;
      const anywhere = () => ctrl || (!isTyping(event.target) && !typing.holds());
      if (matchesShortcut(bindings.palette, event) && anywhere()) {
        event.preventDefault();
        if (palette) closePalette();
        else if (!isUnderOverlay()) openPalette();
        return;
      }
      if (help && matchesShortcut(bindings.help, event) && anywhere()) {
        event.preventDefault();
        closeHelp();
        return;
      }
      if (event.altKey || event.defaultPrevented || (!ctrl && isTyping(event.target)) || isUnderOverlay()) return;
      if (matchesShortcut(bindings.undo, event)) {
        if (!isTyping(event.target) && toast.undo()) event.preventDefault();
        return;
      }
      if (!ctrl && typing.holds()) return;
      // Ctrl+1 to Ctrl+9: the Inbox's Sessions by position, by physical key (AZERTY's 1 types &).
      const position = ctrl && !event.shiftKey ? /^Digit([1-9])$/.exec(event.code)?.[1] : undefined;
      if (position) {
        event.preventDefault();
        const session = waiting[Number(position) - 1];
        if (session) select(session);
        return;
      }
      if (event.repeat && matchesShortcut(bindings.archive, event)) return event.preventDefault();
      const sessionId = sidebarSessionId(event.target);
      const onRow = sessionId !== undefined && SIDEBAR_COMMANDS.find((name) => matchesShortcut(bindings[name], event));
      if (onRow) {
        event.preventDefault();
        return setSidebarCommand({ sessionId, run: onRow });
      }
      const action = actions.find((a) => a.shortcut && matchesShortcut(a.shortcut, event));
      if (!action) return;
      event.preventDefault();
      action.run(focusedElement());
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, []);

  const newButtons = (
    <NewButtons onNewSession={openNewSessionForm} onFromIssue={forgeProjects.length > 0 ? (returnFocus) => setPickingForIssue({ returnFocus }) : undefined} onAddProject={addProject} />
  );

  return (
    <NewSessionContext.Provider value={startNewSessionOn}>
      <OpenScheduleContext.Provider value={openSchedule}>
      <AddProjectContext.Provider value={openAddProject}>
      <SquashMergesProvider value={squashMerges}>
      <WindowLayoutProvider value={layout}>
      <LeavingSessionProvider value={leavingSession}>
      <FoldedGroupsProvider value={foldedGroups}>
      <div className="app" style={{ '--inbox-width': `${layout.inboxWidth}px` } as CSSProperties}>
        <ContextMenuHost />
        <aside className={layout.inboxOpen ? 'side' : 'side rail'} id="inbox" aria-label="Inbox">
          {layout.inboxOpen ? (
            <>
              <ResizeEdge
                side="right"
                label="Resize the Inbox"
                controls="inbox"
                size={layout.inboxWidth}
                min={layout.inboxBounds.min}
                max={layout.inboxBounds.max}
                preferred={layout.inboxBounds.preferred}
                onResize={inbox.resize}
                onReset={inbox.resetWidth}
              />
              <div className="side-top">
                <div className="brand">
                  <Logo working={sessions.some((s) => s.status === 'working')} /> Loom<span className="grow" />
                  {newButtons}
                  <button className="icon-btn" type="button" title="Collapse the Inbox" aria-label="Collapse the Inbox" aria-expanded="true" aria-controls="inbox" onClick={toggleInbox}>
                    <PanelLeftClose />
                  </button>
                </div>
                <button className="search" type="button" title="Search Sessions and actions" aria-label="Search Sessions and actions" aria-haspopup="dialog" onClick={openPalette}>
                  <Search />
                  <span>Search…</span>
                  {bindings.palette && <kbd>{shortcutLabel(bindings.palette)}</kbd>}
                </button>
                {machineFilter.select}
                <MachinesToUpdate onOpen={() => openPage('settings', MACHINES_PAGE_ID)} />
              </div>
            </>
          ) : (
            <>
              <button
                ref={showInbox}
                className="icon-btn"
                type="button"
                title={`Show the Inbox (${inInbox})`}
                aria-label="Show the Inbox"
                aria-description={`${inInbox} in the Inbox`}
                aria-expanded="false"
                aria-controls="inbox"
                onClick={toggleInbox}
              >
                <PanelLeftOpen />
                {inInbox > 0 && (
                  <span className="badge" aria-hidden="true">
                    {inInbox}
                  </span>
                )}
              </button>
              {newButtons}
              <button className="icon-btn" type="button" title="Search Sessions and actions" aria-label="Search Sessions and actions" aria-haspopup="dialog" onClick={openPalette}>
                <Search />
              </button>
              <RailSessions
                sessions={inSidebar}
                projectsWithRemoved={projectsWithRemoved}
                groupByProject={groupByProject}
                selectedId={behind?.id}
                onSelect={reply}
                focusAtUnfold={railFocus}
                command={sidebarCommand}
                onCommandDone={() => setSidebarCommand(undefined)}
              />
            </>
          )}
          <div ref={inboxList} className="side-fold" hidden={!layout.inboxOpen}>
            <InboxList
              sessions={inSidebar}
              projectsWithRemoved={projectsWithRemoved}
              groupByProject={groupByProject}
              selectedId={behind?.id}
              onSelect={reply}
              newSessionShown={view === 'new-session' && !page}
              onOpenNewSessionDraft={() => openNewSession({ projectId: currentProject })}
              onDiscardNewSessionDraft={discardNewSessionDraft}
              shownCloneId={view === 'clone' && !page ? cloneId : undefined}
              onOpenClone={openClone}
              command={layout.inboxOpen ? sidebarCommand : undefined}
              onCommandDone={() => setSidebarCommand(undefined)}
            />
          </div>
          <PageNav rail={!layout.inboxOpen} page={page?.name} onPage={openPage} onFeedback={openFeedback} />
        </aside>
        <div className="main-pane" inert={!!page}>
        {view === 'new-session' ? (
          <NewSession
            key={newSession.generation}
            initialProjectId={newSession.projectId}
            onItsMachine={newSession.onItsMachine}
            pickIssue={newSession.fromIssue}
            initialWorkingCopy={newSession.workingCopy}
            restore={newSession.restore}
            onStarted={select}
            onCloning={openClone}
            revisits={newSession.revisits}
            onLeave={leaveNewSession}
            onDiscard={discardNewSessionDraft}
          />
        ) : view === 'clone' && shownClone ? (
          <CloneView
            key={shownClone.id}
            clone={shownClone}
            project={projects.find(({ id }) => id === shownClone.projectId)}
            askBackToForm={(go) => (draft.held() ? replacing.ask('Going back to this prompt', go) : go())}
            onBackToForm={() => openNewSession({ ...cloneDrafts.takeBack(shownClone), onItsMachine: true })}
            onLeave={() => {
              cloneDrafts.discard(shownClone);
              setView('session');
            }}
          />
        ) : selected ? (
          <SessionView
            key={selected.id}
            session={selected}
            replyRequest={replyRequest}
            turnRequest={turnRequest}
            command={command}
            onCommandDone={() => setCommand(undefined)}
            onRetryableChange={setRetryable}
            onOpenSession={select}
            onBackToForm={(projectId, restore) => openNewSession({ projectId, onItsMachine: true, restore })}
            onFork={(fork) => void forkMessage(fork)}
          />
        ) : loadedProjects?.length === 0 ? (
          <Welcome onAddProject={addProject} onOpenSettings={() => openPage('settings')} />
        ) : reopening ? (
          <main className="main" aria-label="Session" />
        ) : (
          <main className="main" aria-label="Session">
            <div className="empty">
              No Session selected.
              <button type="button" onClick={openNewSessionForm}>
                <MessageSquarePlus className="sm" />
                {SHORTCUTS.newSession.label}
              </button>
            </div>
          </main>
        )}
        </div>
        {page && (
          <PageWindow page={page.name} onClose={closePage}>
            {page.name === 'settings' ? <Settings key={page.settingsPage} startAt={page.settingsPage} /> : page.name === 'dashboard' ? <Dashboard onOpenSession={select} /> : page.name === 'schedules' ? <Schedules shownId={page.scheduleId} onOpenSession={select} /> : page.name === 'merge-requests' ? <MyMergeRequests onOpenSession={select} onStartSession={(project, { branch, prompt }) => startNewSession({ projectId: project.id, prompt, restore: { choices: { projectId: project.id, workingCopy: 'existing', existing: { branch: { name: branch, remote: true } } } } })} /> : page.name === 'issues' ? <MyIssues onOpenSession={select} onStartSession={(project, issue) => startNewSession({ projectId: project.id, restore: { choices: { projectId: project.id, issue } } })} /> : <Projects adder={adder} onStartSession={(project) => startNewSession({ projectId: project.id, onItsMachine: true })} />}
          </PageWindow>
        )}
        {pickingForIssue && (
          <ProjectPicker
            projects={forgeProjects}
            highlightedId={currentProject}
            onClose={() => {
              setPickingForIssue(undefined);
              pickingForIssue.returnFocus?.focus();
            }}
            onPick={(project) => {
              setPickingForIssue(undefined);
              pickingForIssue.returnFocus?.focus();
              startNewSession({ projectId: project.id, fromIssue: true });
            }}
          />
        )}
        {replacing.dialog}
        {help && <ShortcutHelp onClose={closeHelp} />}
        {feedback && (
          <FeedbackDialog
            onClose={() => {
              feedback.returnFocus?.focus();
              setFeedback(undefined);
            }}
          />
        )}
        {palette && (
          <CommandPalette
            actions={actions}
            sessions={sessions}
            projects={projects}
            onClose={closePalette}
            onOpenSession={(session, itemId) => {
              setPalette(undefined);
              select(session);
              if (itemId !== undefined) setTurnRequest({ itemId });
            }}
            onRun={(action) => {
              palette.returnFocus?.focus();
              setPalette(undefined);
              action.run(palette.returnFocus);
            }}
          />
        )}
      </div>
      </FoldedGroupsProvider>
      </LeavingSessionProvider>
      </WindowLayoutProvider>
      </SquashMergesProvider>
      </AddProjectContext.Provider>
      </OpenScheduleContext.Provider>
    </NewSessionContext.Provider>
  );
}

const SIDEBAR_COMMANDS = ['archive', 'markUnread'] as const satisfies ShortcutName[];

function focusedElement(): HTMLElement | null {
  return document.activeElement instanceof HTMLElement ? document.activeElement : null;
}

function stepWaiting(waiting: Session[], shown: Session | undefined, step: 1 | -1): Session | undefined {
  if (!waiting.length) return undefined;
  const at = shown ? waiting.findIndex((s) => s.id === shown.id) : -1;
  const from = at < 0 && step < 0 ? waiting.length : at;
  const next = waiting[(from + step + waiting.length) % waiting.length];
  return next?.id === shown?.id ? undefined : next;
}

function paletteActions(app: {
  bindings: Bindings;
  projects: Project[];
  forgeProjects: Project[];
  session: Session | undefined;
  nextWaiting: Session | undefined;
  previousWaiting: Session | undefined;
  retryable: boolean;
  reply: (session: Session) => void;
  newSession: (returnFocus: HTMLElement | null) => void;
  newSessionFromIssue: (returnFocus: HTMLElement | null) => void;
  addProject: () => void;
  select: (session: Session) => void;
  command: (command: SessionCommand) => void;
  setTheme: (theme: ThemeChoice) => void;
  openPage: (page: Page) => void;
  showHelp: (returnFocus: HTMLElement | null) => void;
  sendFeedback: (returnFocus: HTMLElement | null) => void;
  toggleInbox: () => void;
}): PaletteAction[] {
  const { session, nextWaiting, previousWaiting } = app;
  const shortcutAction = (name: ShortcutName, icon: LucideIcon, run: PaletteAction['run']): PaletteAction => ({ label: SHORTCUTS[name].label, icon, shortcut: app.bindings[name], run });
  const project = session && app.projects.find((p) => p.id === session.projectId);
  const active = session && session.status !== 'archived' && !session.worktreeMissing ? session : undefined;
  const hasGit = session && usesGit(session, project);
  const mergeRequest = active?.mergeRequest;
  const canCreateMergeRequest = active && !mergeRequest && project?.forge.state === 'available';
  const open = session && session.status !== 'archived' ? session : undefined;
  const actions: Array<PaletteAction | false | undefined> = [
    shortcutAction('newSession', MessageSquarePlus, app.newSession),
    app.forgeProjects.length > 0 && shortcutAction('newSessionFromIssue', CircleDot, app.newSessionFromIssue),
    shortcutAction('addProject', FolderOpen, app.addProject),
    nextWaiting && shortcutAction('nextWaiting', ArrowRightToLine, () => app.select(nextWaiting)),
    previousWaiting && shortcutAction('previousWaiting', ArrowLeftToLine, () => app.select(previousWaiting)),
    active?.status === 'waiting' && shortcutAction('reply', Reply, () => app.reply(active)),
    app.retryable && shortcutAction('retry', RotateCw, () => app.command('retry')),
    mergeRequest && {
      ...shortcutAction('mergeRequest', GitPullRequest, () => app.command('toggleMergeRequest')),
      label: `Show Merge request ${mergeRequestRef(project?.forge.kind, mergeRequest.number)} for this Session`,
    },
    mergeRequest && {
      label: `Open Merge request ${mergeRequestRef(project?.forge.kind, mergeRequest.number)} on ${forgeName(project?.forge.kind)}`,
      icon: ExternalLink,
      run: () => app.command('openMergeRequest'),
    },
    canCreateMergeRequest && {
      ...shortcutAction('mergeRequest', GitPullRequestCreate, () => app.command('requestMergeRequest')),
      label: 'Create Merge request for this Session',
    },
    mergeRequest && project?.forge.state === 'available' && {
      label: `Update Merge request ${mergeRequestRef(project.forge.kind, mergeRequest.number)} for this Session`,
      icon: GitPullRequestArrow,
      run: () => app.command('requestMergeRequest'),
    },
    active && project?.forge.state === 'available' && { label: 'Link Merge request…', icon: Link, run: () => app.command('linkMergeRequest') },
    session && openable(session) && shortcutAction('openInEditor', CodeXml, () => app.command('openInEditor')),
    session && openable(session) && { label: 'Open in terminal', icon: ExternalLink, run: () => app.command('openInTerminal') },
    active && shortcutAction('toggleTerminal', SquareTerminal, () => app.command('toggleTerminal')),
    shortcutAction('toggleInbox', PanelLeftClose, app.toggleInbox),
    session && shortcutAction('toggleSideArea', PanelRight, () => app.command('toggleSideArea')),
    hasGit && shortcutAction('toggleDiff', FileDiff, () => app.command('toggleChanges')),
    hasGit && shortcutAction('reviewChanges', Maximize2, () => app.command('reviewChanges')),
    session && shortcutAction('toggleOutline', ListTree, () => app.command('toggleOutline')),
    session && shortcutAction('sessionDetails', Info, () => app.command('sessionDetails')),
    session && canMarkUnread(session) && shortcutAction('markUnread', Mail, () => app.command('markUnread')),
    session && canSnooze(session) && { label: 'Snooze this Session…', icon: AlarmClock, run: () => app.command('snooze') },
    session && isSnoozed(session) && { label: 'Wake this Session', icon: AlarmClockOff, run: () => app.command('wake') },
    session && project && { label: 'Rename this Session…', icon: Pencil, run: () => app.command('rename') },
    open && { ...shortcutAction('archive', Archive, () => app.command('archive')), shortcut: awaitsAnswer(open) ? undefined : app.bindings.archive },
    session?.status === 'archived' && project && { label: 'Reopen this Session', icon: ArchiveRestore, run: () => app.command('reopen') },
    session && { label: 'Delete this Session…', icon: Trash2, run: () => app.command('delete') },
    { label: `Theme: ${MATCH_SYSTEM_LABEL}`, icon: Palette, run: () => app.setTheme('system') },
    ...(Object.keys(THEMES) as Theme[]).map((theme) => ({ label: `Theme: ${THEMES[theme].label}`, icon: Palette, run: () => app.setTheme(theme) })),
    { label: 'Open Projects', icon: FolderGit2, run: () => app.openPage('projects') },
    { label: 'Open Schedules', icon: CalendarClock, run: () => app.openPage('schedules') },
    { label: 'Open Dashboard', icon: ChartColumn, run: () => app.openPage('dashboard') },
    shortcutAction('settings', SettingsIcon, () => app.openPage('settings')),
    shortcutAction('help', Keyboard, app.showHelp),
    { label: 'Send feedback…', icon: MessageSquareText, run: app.sendFeedback },
  ];
  return actions.filter((action): action is PaletteAction => !!action);
}

function currentProjectId(selected: Session | undefined, sessions: Session[], projects: ShownProject[]): number | undefined {
  const groupIds = new Map(projects.map((p) => [p.id, groupIdOf(p)]));
  const current = selected && groupIds.get(selected.projectId);
  if (current !== undefined) return current;
  const latest = sessions.filter((s) => groupIds.has(s.projectId)).reduce<Session | undefined>((latest, s) => (!latest || s.updatedAt > latest.updatedAt ? s : latest), undefined);
  return latest && groupIds.get(latest.projectId);
}

function opensOnDraft({ projectId, onItsMachine, fromIssue, workingCopy, restore }: NewSessionStart, choices: NewSessionChoices | undefined, projects: ShownProject[]): boolean {
  const named = projects.find((p) => p.id === projectId);
  const sameProjectAsDraft = projectId === choices?.projectId || (!onItsMachine && !!named && sameProject(named, projects).some((p) => p.id === choices?.projectId));
  return !workingCopy && !restore && sameProjectAsDraft && !(fromIssue && choices?.issue);
}

function NewButtons({ onNewSession, onFromIssue, onAddProject }: { onNewSession: () => void; onFromIssue?: (returnFocus: HTMLElement | null) => void; onAddProject: () => void }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const { newSession } = useBindings();
  const { label } = SHORTCUTS.newSession;
  const pick = (run: () => void) => () => {
    setOpen(false);
    run();
  };
  return (
    <span className="new-buttons">
      <button type="button" title={newSession ? `${label} (${shortcutLabel(newSession)})` : label} aria-label={label} onClick={onNewSession}>
        <Plus />
      </button>
      <button ref={trigger} type="button" title="More ways to start" aria-label="More ways to start" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <ChevronDown className="sm" />
      </button>
      {open && (
        <Popover anchor={trigger} role="menu" label="More ways to start" onClose={() => setOpen(false)}>
          {onFromIssue && (
            <button type="button" role="menuitem" onClick={pick(() => onFromIssue(trigger.current))}>
              <CircleDot className="sm" />
              {SHORTCUTS.newSessionFromIssue.label}
            </button>
          )}
          <button type="button" role="menuitem" onClick={pick(onAddProject)}>
            <FolderOpen className="sm" />
            {SHORTCUTS.addProject.label}
          </button>
        </Popover>
      )}
    </span>
  );
}

function PageNav({ rail, page, onPage, onFeedback }: { rail: boolean; page: Page | undefined; onPage: (page: Page) => void; onFeedback: (returnFocus: HTMLElement) => void }) {
  const someCouldNotStart = (useTopic('schedules') ?? []).some(couldNotStart);
  return (
    <nav className={rail ? 'rail-foot' : 'side-foot'}>
      <FootButton label="Settings" icon={SettingsIcon} current={page === 'settings'} onClick={() => onPage('settings')} />
      <FootButton label="Projects" icon={FolderGit2} current={page === 'projects'} onClick={() => onPage('projects')} />
      <FootButton label="My merge requests" icon={GitPullRequest} current={page === 'merge-requests'} onClick={() => onPage('merge-requests')} />
      <FootButton label="My issues" icon={CircleDot} current={page === 'issues'} onClick={() => onPage('issues')} />
      <FootButton label="Schedules" icon={CalendarClock} current={page === 'schedules'} alert={someCouldNotStart ? 'A Schedule could not start its Session' : undefined} onClick={() => onPage('schedules')} />
      <FootButton label="Send feedback" icon={MessageSquareText} current={false} onClick={(event) => onFeedback(event.currentTarget)} />
      <span className="grow" />
      <RestartToUpdate />
      <FootButton label="Dashboard" icon={ChartColumn} current={page === 'dashboard'} onClick={() => onPage('dashboard')} />
    </nav>
  );
}

function RestartToUpdate() {
  const update = useTopic('update');
  const api = useApi();
  const toast = useToast();
  if (update?.state !== 'ready') return null;
  const restart = () => api.invoke('update.restart').catch((error: Error) => toast.show({ message: error.message, failed: true }));
  return (
    <button className="icon-btn update-btn" type="button" title={`Loom ${update.version} is downloaded: restart to install it now, or it installs on the next quit`} aria-label="Restart to update" onClick={() => void restart()}>
      <CircleFadingArrowUp />
    </button>
  );
}

function FootButton({ label, icon: Icon, current, alert, onClick }: { label: string; icon: LucideIcon; current: boolean; alert?: string; onClick: (event: MouseEvent<HTMLButtonElement>) => void }) {
  return (
    <button className="icon-btn" type="button" title={alert ? `${label}: ${alert}` : label} aria-label={label} aria-description={alert} aria-haspopup="dialog" aria-current={current ? 'page' : undefined} onClick={onClick}>
      <Icon />
      {alert && <span className="foot-alert" aria-hidden />}
    </button>
  );
}
