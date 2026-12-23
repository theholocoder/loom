import { ArchiveRestore, ChartColumn, CircleCheckBig, CircleX, Folder, FolderGit2, FolderOpen, GitBranch, Image as ImageIcon, LoaderCircle, MessageSquarePlus, Palette, Search, Trash2, TriangleAlert, X } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { FORGE_CLI, GLAB_MIN_VERSION, WORKING_COPY_CHOICES, type Commands, type EnvironmentStatus, type ForgeStatus, type ModelPick, type Project, type ProjectEdit, type RestorableProject, type UnsavedSession, type WorkingCopyChoice } from '../shared/api';
import { distroOf, NATIVE_ENVIRONMENT_ID } from '../shared/environment-ids';
import { isSlowCheckout } from '../shared/environment-paths';
import { branchPrefixError, branchPrefixOf, defaultBranchError, defaultBranchOf } from '../shared/branches';
import { AVATAR_MAX, avatarError, avatarText, PROJECT_COLOR_NAMES, PROJECT_COLORS, projectNameError, type ProjectColor } from '../shared/projects';
import { ErrorText } from './ErrorText';
import { useApi, useTopic } from './api';
import { unsavedWorkSummary } from './Archive';
import { FIRST_READY, useAgentOptions } from './agents';
import { useCheckoutModels } from './checkout';
import { copyable } from './ContextMenu';
import { effortsOf, ModelPickers } from './ModelPicker';
import { ForgeMark } from './ForgeMark';
import { ProjectAvatar, projectColor } from './ProjectAvatar';
import { Select } from './Popover';
import { filterProjects } from './ProjectPicker';
import { machineRunning, MachineTag, runsHere, THIS_MACHINE_LABEL, useMachinesInView, useOwnEnvironments } from './machines';
import { groupIdOf, onePerGroup, useShownProjects, type ShownProject } from './shown-projects';
import { SaveFeedback, Setting, SettingsCard, TextSetting, useSaving } from './SettingControls';
import { SHORTCUTS } from './shortcuts';
import { ErrorAlert, useAction } from './action';
import { ConfirmDialog } from './ConfirmDialog';
import { scrimKeepingFocus } from './modal-focus';
import { DELEGATION_INSTRUCTIONS_EXAMPLE } from '../shared/nested-sessions';
import { WORKTREE_SCRIPT_TIMEOUT_MINUTES, worktreeScriptError } from '../shared/worktree-script';
import { NestedSessionsIcon, DelegationInstructionsSetting, TAKEN_AT_NEXT_START } from './NestedSessions';
import { countText } from '../shared/counted';
import { Scrim } from './page-cover';

export interface AddedProject {
  project: Project;
  restored: boolean;
}

export interface ProjectAdder {
  linking: boolean;
  error?: string;
  added?: AddedProject;
  link(onAdded?: (added: AddedProject) => void): Promise<void>;
  dismiss(): void;
  dialog: ReactNode;
}

export function useProjectAdder(): ProjectAdder {
  const api = useApi();
  const environments = useOwnEnvironments() ?? [];
  const [linking, setLinking] = useState(false);
  const [error, setError] = useState<string>();
  const [added, setAdded] = useState<AddedProject>();
  const [choosing, setChoosing] = useState(false);
  const [offer, setOffer] = useState<{ checkout: CheckoutPick; project: RestorableProject }>();
  const [gitOffer, setGitOffer] = useState<AddedProject>();
  const attempt = useRef(0);
  const notifyAdded = useRef<(added: AddedProject) => void>(undefined);
  const finish = (result: AddedProject) => {
    setAdded(result);
    notifyAdded.current?.(result);
  };
  const run = async (action: () => Promise<AddedProject | undefined>) => {
    setError(undefined);
    setAdded(undefined);
    setLinking(true);
    const current = attempt.current;
    try {
      const result = await action();
      if (!result || attempt.current !== current) return;
      if (result.project.checkout.noGit) setGitOffer(result);
      else finish(result);
    } catch (e) {
      if (attempt.current === current) setError((e as Error).message);
    } finally {
      setLinking(false);
    }
  };
  const linkIn = (environmentId: string) =>
    run(async () => {
      const path = await api.invoke('dialogs.chooseFolder', { environmentId });
      if (!path) return undefined;
      const checkout: CheckoutPick = { path, environmentId };
      const project = await api.invoke('projects.restorable', checkout);
      if (!project) return { project: await api.invoke('projects.link', checkout), restored: false };
      setOffer({ checkout, project });
      return undefined;
    });
  const distros = environments.filter((e) => e.distro && e.state !== 'failed');
  const link = async (onAdded?: (added: AddedProject) => void) => {
    notifyAdded.current = onAdded;
    if (distros.length > 0) setChoosing(true);
    else await linkIn(NATIVE_ENVIRONMENT_ID);
  };
  const answer = (restore: boolean) => {
    if (!offer) return;
    setOffer(undefined);
    void run(async () => ({
      project: await api.invoke('projects.link', restore ? { ...offer.checkout, restore: offer.project.id } : offer.checkout),
      restored: restore,
    }));
  };
  const answerGit = async (init: boolean) => {
    if (!gitOffer) return;
    setGitOffer(undefined);
    if (!init) return finish(gitOffer);
    const current = attempt.current;
    setLinking(true);
    try {
      const project = await api.invoke('projects.initGit', { id: gitOffer.project.id });
      if (attempt.current === current) finish({ ...gitOffer, project });
    } catch (e) {
      if (attempt.current !== current) return;
      setAdded(gitOffer);
      setError((e as Error).message);
    } finally {
      setLinking(false);
    }
  };
  const chosen = (environmentId: string) => {
    setChoosing(false);
    void linkIn(environmentId);
  };
  const cancel = () => {
    notifyAdded.current = undefined;
    setChoosing(false);
    setOffer(undefined);
  };
  const dialog = choosing ? (
    <EnvironmentChoice distros={distros} onChoose={chosen} onCancel={cancel} />
  ) : gitOffer ? (
    <GitOffer project={gitOffer.project} onAnswer={(init) => void answerGit(init)} />
  ) : (
    offer && <RestoreOffer project={offer.project} onRestore={() => answer(true)} onNew={() => answer(false)} onCancel={cancel} />
  );
  const dismiss = useCallback(() => {
    attempt.current++;
    notifyAdded.current = undefined;
    setError(undefined);
    setAdded(undefined);
    setChoosing(false);
    setOffer(undefined);
    setGitOffer(undefined);
  }, []);
  return { linking, error, added, link, dismiss, dialog };
}

type CheckoutPick = Commands['projects.restorable']['params'];

function EnvironmentChoice({ distros, onChoose, onCancel }: { distros: EnvironmentStatus[]; onChoose: (environmentId: string) => void; onCancel: () => void }) {
  const [picked, setPicked] = useState(distros[0]!.id);
  const name = useId();
  const choose = useRef<HTMLButtonElement>(null);
  useEffect(() => choose.current?.focus(), []);
  const options = [{ id: NATIVE_ENVIRONMENT_ID, label: 'Windows' }, ...distros.map((d) => ({ id: d.id, label: `${d.label} (WSL)` }))];
  return (
    <Scrim {...scrimKeepingFocus(onCancel)}>
      <div className="card modal" role="dialog" aria-modal="true" aria-labelledby={`${name}-title`} aria-describedby={`${name}-text`} tabIndex={-1}>
        <div className="card-head">
          <FolderGit2 className="sm" />
          <h3 id={`${name}-title`}>Where does the Project's work run?</h3>
        </div>
        <p id={`${name}-text`}>Its agent, git and Forge CLI run there. A folder in a WSL distro works fastest in the distro's own folders.</p>
        <div className="environment-choice">
          {options.map((option) => (
            <label key={option.id} className="row">
              <input type="radio" name={name} checked={picked === option.id} onChange={() => setPicked(option.id)} />
              {option.label}
            </label>
          ))}
        </div>
        <div className="row modal-actions">
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
          <button ref={choose} type="button" className="primary" onClick={() => onChoose(picked)}>
            Choose the folder…
          </button>
        </div>
      </div>
    </Scrim>
  );
}

function SlowCheckout({ project }: { project: Project }) {
  const { environmentId, path } = project.checkout;
  if (!isSlowCheckout(project.checkout)) return null;
  const distro = distroOf(environmentId);
  return (
    <div className="warn page-note" role="note" aria-label="Slow checkout">
      <TriangleAlert className="sm" /> {path} is on a Windows drive: git and the agent are slow there from {distro}. For speed, clone it into {distro}'s own folders, like ~/code, and add that clone.
    </div>
  );
}

function RestoreOffer({ project, onRestore, onNew, onCancel }: { project: RestorableProject; onRestore: () => void; onNew: () => void; onCancel: () => void }) {
  const archived = countText(project.sessions, 'archived Session');
  const restoredWith = project.sessions === 0 ? 'its usage history' : `its ${archived} and usage history`;
  return (
    <ConfirmDialog
      id="restore"
      icon={<ArchiveRestore className="sm" />}
      title={`Restore ${project.name}?`}
      text={`This folder is a Project you removed. Restore ${project.name} with ${restoredWith}, or start a new Project?`}
      focusCancel={false}
      onCancel={onCancel}
    >
      <button type="button" onClick={onNew}>
        New Project
      </button>
      <button autoFocus type="button" className="primary" onClick={onRestore}>
        Restore
      </button>
    </ConfirmDialog>
  );
}

const WHAT_GIT_GIVES = "With git, a Project's Sessions can each have their own worktree and branch, and Loom shows what they changed. Without it, they all work in the folder itself.";

function GitOffer({ project, onAnswer }: { project: Project; onAnswer: (init: boolean) => void }) {
  return (
    <ConfirmDialog
      id="init-git"
      icon={<GitBranch className="sm" />}
      title={`Initialize git in ${project.name}?`}
      text={`This folder has no git repository. ${WHAT_GIT_GIVES} You can also do it later, in the Project's settings.`}
      cancelLabel="Continue without git"
      focusCancel={false}
      onCancel={() => onAnswer(false)}
    >
      <button autoFocus type="button" className="primary" onClick={() => onAnswer(true)}>
        Initialize git
      </button>
    </ConfirmDialog>
  );
}

function InitGit({ project }: { project: Project }) {
  const api = useApi();
  const { busy, error, run } = useAction();
  return (
    <>
      <button type="button" disabled={busy} onClick={() => void run(() => api.invoke('projects.initGit', { id: project.id }))}>
        <GitBranch className="sm" />
        Initialize git
      </button>
      <ErrorAlert error={error} />
    </>
  );
}

export function Projects({ adder, onStartSession }: { adder: ProjectAdder; onStartSession: (project: Project) => void }) {
  const api = useApi();
  const projects = useTopic('projects') ?? [];
  const shown = useShownProjects() ?? [];
  const leads = onePerGroup(shown);
  const environments = useTopic('environments') ?? [];
  useEffect(() => {
    api.invoke('projects.check').catch((error: unknown) => console.error('Forge detection failed:', error));
  }, [api]);
  const { dismiss } = adder;
  useEffect(() => dismiss, [dismiss]);

  const [picked, setPicked] = useState<number>();
  const [filter, setFilter] = useState('');
  const addedId = adder.added?.project.id;
  const [seenAdded, setSeenAdded] = useState(addedId);
  if (addedId !== seenAdded) {
    setSeenAdded(addedId);
    if (addedId !== undefined) {
      setPicked(addedId);
      setFilter('');
    }
  }
  const selected = projects.find((p) => p.id === picked) ?? projects[0];
  const selectedShown = shown.find((p) => p.id === selected?.id);
  const selectedGroup = selectedShown && groupIdOf(selectedShown);
  const listed = filterProjects(leads, filter);
  const page = useRef<HTMLDivElement>(null);
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    if (page.current) page.current.scrollTop = 0;
    if (document.activeElement === document.body) nav.current?.querySelector<HTMLElement>('[aria-current="page"]')?.focus();
  }, [selected?.id]);
  const addButton = useRef<HTMLButtonElement>(null);
  const adding = adder.linking || !!adder.dialog;
  const wasAdding = useRef(adding);
  useEffect(() => {
    if (wasAdding.current && !adding && !adder.added && document.activeElement === document.body) addButton.current?.focus();
    wasAdding.current = adding;
  }, [adding, adder.added]);
  const onFilterKey = (event: KeyboardEvent) => {
    if (event.key === 'Enter' && listed[0]) {
      event.preventDefault();
      setPicked(listed[0].id);
    } else if (event.key === 'Escape' && filter) {
      event.stopPropagation();
      setFilter('');
    }
  };

  const environmentLabel = (id: string) => environments.find((e) => e.id === id)?.label ?? id;
  return (
    <div className="settings projects-page">
      <div className="settings-layout">
        <aside className="settings-side">
          <h1>Projects</h1>
          <button ref={addButton} className={adder.added ? undefined : 'primary'} type="button" disabled={adder.linking} onClick={() => void adder.link()}>
            <FolderOpen className="sm" />
            {SHORTCUTS.addProject.label}
          </button>
          {leads.length > FILTER_FROM && (
            <label className="settings-search">
              <Search className="sm" />
              <input type="search" aria-label="Filter Projects" placeholder="Filter Projects" value={filter} spellCheck={false} onChange={(event) => setFilter(event.target.value)} onKeyDown={onFilterKey} />
            </label>
          )}
          {projects.length > 0 && (
            <nav ref={nav} className="settings-nav" aria-label="Projects">
              {listed.map((project) => (
                <ProjectNavItem key={project.id} project={project} current={project.id === selectedGroup} onPick={() => setPicked(project.id)} />
              ))}
              {listed.length === 0 && <div className="muted project-nav-none">No Project matches “{filter.trim()}”.</div>}
            </nav>
          )}
        </aside>
        <div className="settings-sections" ref={page}>
          {adder.dialog && createPortal(adder.dialog, document.body)}
          {adder.added && <NextStep added={adder.added} onDismiss={dismiss} />}
          {adder.error && (
            <div className="page-error">
              <CircleX className="sm" aria-hidden="true" />
              <ErrorAlert error={adder.error} />
              <button className="icon-btn sm" type="button" title="Dismiss" aria-label="Dismiss" onClick={dismiss}>
                <X />
              </button>
            </div>
          )}
          {selected && <MachineSwitch projects={shown.filter((p) => groupIdOf(p) === selectedGroup)} selected={selected.id} onPick={setPicked} />}
          {selected ? (
            <ProjectSettings key={selected.id} project={selected} environmentLabel={environmentLabel(selected.checkout.environmentId)} justAdded={addedId === selected.id} onStartSession={() => onStartSession(selected)} />
          ) : (
            <div className="card">
              <div className="empty">
                <FolderGit2 className="sm" />
                No Projects yet. Add a folder on this machine with "{SHORTCUTS.addProject.label}".
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

const FILTER_FROM = 6;

function ProjectNavItem({ project, current, onPick }: { project: Project; current: boolean; onPick: () => void }) {
  return (
    <button type="button" aria-current={current ? 'page' : undefined} title={project.checkout.path} onClick={onPick}>
      <ProjectAvatar project={project} size={20} />
      <span className="ellipsis">{project.name}</span>
      <MachineTag id={project.id} />
      {forgeNeedsFixing(project.forge) && (
        <>
          <TriangleAlert className="sm project-nav-warn" aria-hidden="true" />
          <span className="sr-only">, Forge features off</span>
        </>
      )}
    </button>
  );
}

function MachineSwitch({ projects, selected, onPick }: { projects: ShownProject[]; selected: number; onPick: (id: number) => void }) {
  const machines = useMachinesInView();
  if (projects.length < 2) return null;
  const nameOf = (id: number) => machineRunning(id, machines)?.name ?? THIS_MACHINE_LABEL;
  return (
    <div className="machine-switch">
      <span className="seg" role="radiogroup" aria-label="Machine">
        {projects.map(({ id }) => (
          <button key={id} type="button" role="radio" className={id === selected ? 'on' : undefined} aria-checked={id === selected} onClick={() => onPick(id)}>
            {nameOf(id)}
          </button>
        ))}
      </span>
    </div>
  );
}

function NextStep({ added: { project, restored }, onDismiss }: { added: AddedProject; onDismiss: () => void }) {
  return (
    <>
      <div className="row page-note">
        <span role="status">
          {restored ? 'Restored' : 'Added'} {project.name}.
        </span>
        <span className="muted">Check its settings below, then start a Session in it.</span>
        <span className="grow" />
        <button className="icon-btn sm" type="button" title="Dismiss" aria-label="Dismiss" onClick={onDismiss}>
          <X />
        </button>
      </div>
      <SlowCheckout project={project} />
    </>
  );
}

function ProjectSettings({ project, environmentLabel, justAdded, onStartSession }: { project: Project; environmentLabel: string; justAdded: boolean; onStartSession: () => void }) {
  const api = useApi();
  const id = `project-${project.id}`;
  const reason = forgeOffReason(project.forge, environmentLabel);
  const edit: EditProject = (change) => api.invoke('projects.edit', { id: project.id, ...change });
  const settings = useTopic('settings');
  const hasGit = !project.checkout.noGit;
  const nestedSessionsOn = settings?.nestedSessions ?? false;
  return (
    <>
      <header className="project-header">
        <ProjectAvatar project={project} size={36} />
        <div className="project-header-text">
          <h2 className="ellipsis" title={project.name}>
            {project.name}
          </h2>
          <span className="tech muted ellipsis" title={project.checkout.path} {...copyable('path', project.checkout.path)}>
            {project.checkout.path}
          </span>
        </div>
        <button className={justAdded ? 'primary' : undefined} type="button" onClick={onStartSession}>
          <MessageSquarePlus className="sm" />
          Start a Session
        </button>
      </header>

      <SettingsCard id={`${id}-general`} icon={Palette} title="General">
        <Setting title="Name" description="How the Project shows in the Inbox, the Dashboard and the Project picker.">
          <TextSetting label="Name" stored={project.name} width="24ch" check={projectNameError} save={(_, name) => edit({ name }).then((p) => p.name)} />
        </Setting>
        <Setting title="Colour" description="Marks the Project's Sessions wherever they show." wide>
          <ProjectColorPicker color={project.color} edit={edit} />
        </Setting>
        <Setting title="Avatar" description={`Up to ${AVATAR_MAX} characters, or an emoji. Empty, the name's first letters.`}>
          <TextSetting
            label="Avatar"
            stored={project.avatar ?? ''}
            width="8ch"
            placeholder={avatarText({ name: project.name })}
            check={avatarError}
            save={(_, avatar) => edit({ avatar: avatar.trim() || null }).then((p) => p.avatar ?? '')}
          />
        </Setting>
        {runsHere(project) && (
          <Setting title="Avatar image" description="A PNG, JPEG, GIF, WebP or SVG image of at most 1 MB, shown instead of the avatar's characters. Loom keeps its own copy.">
            <AvatarImagePicker project={project} edit={edit} />
          </Setting>
        )}
      </SettingsCard>

      <SettingsCard id={`${id}-sessions`} icon={GitBranch} title="New Sessions">
        {hasGit && (
          <>
            <Setting title="Branch prefix" description="What the branch of each new worktree Session starts with.">
              <TextSetting
                label="Branch prefix"
                stored={project.branchPrefix}
                width="16ch"
                check={branchPrefixError}
                hint={(value) => (branchPrefixError(value) ? 'Not a valid branch prefix' : <span className="tech">{`${branchPrefixOf(value)}/<session>`}</span>)}
                save={(_, branchPrefix) => api.invoke('projects.setBranchPrefix', { id: project.id, branchPrefix }).then((p) => p.branchPrefix)}
              />
            </Setting>
            <Setting title="Default branch" description="What new worktree Sessions branch from, on origin or else local, and what Changes compares with when where a branch started isn't known. Empty, origin's default branch.">
              <TextSetting
                label="Default branch"
                stored={project.defaultBranch ?? ''}
                width="16ch"
                placeholder="git's own"
                check={defaultBranchError}
                save={(_, branch) => edit({ defaultBranch: defaultBranchOf(branch) || null }).then((p) => p.defaultBranch ?? '')}
              />
            </Setting>
            <Setting
              title="Worktree script"
              description={`Runs in each worktree Loom creates for a Session, before its agent starts: with your $SHELL on Linux, macOS and WSL, with PowerShell on Windows. $LOOM_CHECKOUT is the checkout's folder. Stopped after ${WORKTREE_SCRIPT_TIMEOUT_MINUTES} minutes. If it fails, the agent starts anyway and is told why.`}
              wide
            >
              <TextSetting
                label="Worktree script"
                stored={project.worktreeScript ?? ''}
                multiline
                placeholder="For example: pnpm install"
                check={worktreeScriptError}
                save={(_, script) => edit({ worktreeScript: script.trim() || null }).then((p) => p.worktreeScript ?? '')}
              />
            </Setting>
            <Setting title="Default working copy" description={`Where new Sessions in ${project.name} work, until another is picked.`}>
              <DefaultWorkingCopyPicker project={project} edit={edit} />
            </Setting>
          </>
        )}
        <Setting title="Default agent" description={`New Sessions in ${project.name} start on it, where it is ready, until another is picked.`}>
          <DefaultAgentPicker project={project} edit={edit} />
        </Setting>
        <Setting title="Default model" description={`The model of its default agent new Sessions in ${project.name} start on, until another is picked.`}>
          <DefaultModelPicker project={project} edit={edit} />
        </Setting>
      </SettingsCard>

      <SettingsCard id={`${id}-dashboard`} icon={ChartColumn} title="Dashboard">
        <Setting title="Show in the Dashboard" description={`Off, the Dashboard counts ${project.name}'s tokens in "Other projects".`}>
          <DashboardToggle project={project} edit={edit} />
        </Setting>
      </SettingsCard>

      {nestedSessionsOn && (
        <SettingsCard id={`${id}-nested-sessions`} icon={NestedSessionsIcon} title="Nested sessions">
          <Setting title="Delegation instructions" description={`What ${project.name}'s Sessions are told about steering delegated work your way, after Loom's own instructions. Empty, the default in Settings. ${TAKEN_AT_NEXT_START}`} wide>
            <DelegationInstructionsSetting
              stored={project.delegationInstructions ?? ''}
              placeholder={settings?.delegationInstructions || DELEGATION_INSTRUCTIONS_EXAMPLE}
              save={(_, instructions) => edit({ delegationInstructions: instructions.trim() || null }).then((p) => p.delegationInstructions ?? '')}
            />
          </Setting>
        </SettingsCard>
      )}

      <SettingsCard id={`${id}-checkout`} icon={hasGit ? FolderGit2 : Folder} title={hasGit ? 'Checkout' : 'Folder'}>
        <Setting title="Folder" description={hasGit ? "The git checkout the Project's Sessions work in, or branch their worktrees from." : "The folder the Project's Sessions work in."} wide>
          <span className="tech project-path" {...copyable('path', project.checkout.path)}>
            {project.checkout.path}
          </span>
        </Setting>
        <Setting title="Environment" description={hasGit ? "Where the Project's agent, git and Forge CLI run." : "Where the Project's agent runs."}>
          <span>{environmentLabel}</span>
        </Setting>
        {hasGit ? (
          <Setting title="Forge" description="Issues, Merge requests and Babysit, through the Forge's CLI.">
            <div className="project-forge">
              <ForgeCell forge={project.forge} />
            </div>
            {reason && (
              <div className="warn project-forge-reason" role="note">
                {reason}
              </div>
            )}
          </Setting>
        ) : (
          <Setting title="Git" description={`This folder has no git repository. ${WHAT_GIT_GIVES}`}>
            <InitGit project={project} />
          </Setting>
        )}
      </SettingsCard>

      <SettingsCard id={`${id}-remove`} icon={Trash2} title="Remove">
        <Setting title={`Remove ${project.name}`} description="Loom forgets the Project; its folder stays on disk and its Sessions are Archived, read-only. Adding it again offers to restore it.">
          <RemoveProject project={project} />
        </Setting>
      </SettingsCard>
    </>
  );
}

type EditProject = (change: Omit<ProjectEdit, 'id'>) => Promise<Project>;

function ProjectColorPicker({ color, edit }: { color: ProjectColor; edit: EditProject }) {
  const { save, saved, error } = useSaving();
  const name = useId();
  return (
    <>
      <div role="radiogroup" aria-label="Colour" className="accent-picker">
        {PROJECT_COLOR_NAMES.map((choice) => (
          <label key={choice} className="accent-option">
            <input
              type="radio"
              className="sr-only"
              name={name}
              checked={color === choice}
              onChange={() => void save(edit({ color: choice }))}
            />
            <span className="accent-swatch" aria-hidden="true" style={{ background: projectColor({ color: choice }) }} />
            {PROJECT_COLORS[choice].label}
          </label>
        ))}
      </div>
      <SaveFeedback saved={saved} error={error} />
    </>
  );
}

function AvatarImagePicker({ project, edit }: { project: Project; edit: EditProject }) {
  const api = useApi();
  const { save, saved, error } = useSaving();
  const choose = () =>
    api.invoke('projects.chooseAvatarImage', { id: project.id }).then(
      (picked) => picked && save(Promise.resolve(picked)),
      (e: unknown) => save(Promise.reject(e)),
    );
  return (
    <>
      <div className="row">
        <button type="button" onClick={() => void choose()}>
          <ImageIcon className="sm" />
          {project.avatarImage ? 'Change image…' : 'Choose image…'}
        </button>
        {project.avatarImage && (
          <button type="button" onClick={() => void save(edit({ avatarImage: null }))}>
            Remove image
          </button>
        )}
      </div>
      <SaveFeedback saved={saved} error={error} />
    </>
  );
}

const WORKING_COPY_LABELS: Record<WorkingCopyChoice, string> = {
  worktree: 'New worktree',
  existing: 'Existing branch',
  checkout: 'Checkout',
};

function DefaultWorkingCopyPicker({ project, edit }: { project: Project; edit: EditProject }) {
  const { save, saved, error } = useSaving();
  return (
    <>
      <Select<WorkingCopyChoice>
        label="Default working copy"
        value={project.defaultWorkingCopy ?? 'worktree'}
        options={WORKING_COPY_CHOICES.map((choice) => ({ value: choice, label: WORKING_COPY_LABELS[choice] }))}
        onChange={(defaultWorkingCopy) => void save(edit({ defaultWorkingCopy }))}
      />
      <SaveFeedback saved={saved} error={error} />
    </>
  );
}

function DashboardToggle({ project, edit }: { project: Project; edit: EditProject }) {
  const { save, saved, error } = useSaving();
  return (
    <>
      <input type="checkbox" className="toggle" aria-label="Show in the Dashboard" checked={!project.offDashboard} onChange={(event) => void save(edit({ offDashboard: !event.target.checked }))} />
      <SaveFeedback saved={saved} error={error} />
    </>
  );
}

function DefaultAgentPicker({ project, edit }: { project: Project; edit: EditProject }) {
  const { save, saved, error } = useSaving();
  const options = useAgentOptions(project.checkout.environmentId, project.defaultAgent);
  return (
    <>
      <Select
        label="Default agent"
        value={project.defaultAgent ?? FIRST_READY}
        options={options}
        onChange={(defaultAgent) => void save(edit({ defaultAgent }))}
      />
      <SaveFeedback saved={saved} error={error} />
    </>
  );
}

function DefaultModelPicker({ project, edit }: { project: Project; edit: EditProject }) {
  if (project.defaultAgent === undefined) return <span className="muted">Pick the default agent first.</span>;
  return <AgentDefaultModelPicker project={project} agent={project.defaultAgent} edit={edit} />;
}

function AgentDefaultModelPicker({ project, agent, edit }: { project: Project; agent: string; edit: EditProject }) {
  const models = useCheckoutModels(project.id, agent);
  const { save, saved, error } = useSaving();
  const pick = project.defaultModel;
  const change = (defaultModel: ModelPick | null) => void save(edit({ defaultModel }));
  return (
    <>
      <div className="row project-model">
        <ModelPickers
          agent={agent}
          models={models.listed}
          model={pick?.model}
          efforts={effortsOf(models.listed, pick?.model)}
          effort={pick?.effort}
          onOpen={models.refresh}
          onModel={(model) => change({ model })}
          onEffort={(effort) => pick && change({ model: pick.model, effort })}
        />
      </div>
      {pick && (
        <button type="button" className="link project-model-reset" onClick={() => change(null)}>
          Use {agent}'s own
        </button>
      )}
      <SaveFeedback saved={saved} error={error} />
    </>
  );
}

function RemoveProject({ project }: { project: Project }) {
  const api = useApi();
  const sessions = (useTopic('sessions') ?? []).filter((s) => s.projectId === project.id);
  const [step, setStep] = useState<{ unsaved?: UnsavedSession[] }>();
  const { busy, error, setError, run } = useAction();
  const cancelButton = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => cancelButton.current?.focus(), [step]);
  const close = () => {
    setStep(undefined);
    setError(undefined);
  };
  const cancel = () => {
    if (busy) return;
    close();
    opener.current?.focus();
  };
  const remove = (discard: boolean) => {
    card.current?.focus();
    return run(async () => {
      const result = await api.invoke('projects.remove', discard ? { id: project.id, discard } : { id: project.id });
      if (result.removed) close();
      else setStep({ unsaved: result.unsaved });
    });
  };
  const open = sessions.filter((s) => s.status !== 'archived').length;
  const count = countText(sessions.length, 'Session');
  const schedules = (useTopic('schedules') ?? []).filter((s) => s.projectId === project.id).length;
  const unsaved = step?.unsaved;
  return (
    <>
      <button ref={opener} className="sm" type="button" title={`Remove ${project.name}`} aria-label={`Remove ${project.name}`} onClick={() => setStep({})}>
        Remove
      </button>
      {step && createPortal(
        <Scrim {...scrimKeepingFocus(cancel)}>
          <div ref={card} className="card modal" role="alertdialog" aria-modal="true" aria-labelledby={`remove-${project.id}-title`} aria-describedby={`remove-${project.id}-text`} tabIndex={-1}>
            <div className="card-head">
              <TriangleAlert className="sm warn-icon" />
              <h3 id={`remove-${project.id}-title`}>{unsaved ? `Remove ${project.name} with unsaved work?` : `Remove ${project.name}?`}</h3>
            </div>
            {unsaved ? (
              <div id={`remove-${project.id}-text`}>
                <p>These Sessions' worktrees have unsaved work. Removing the Project removes the worktrees and discards their changes; commits stay on their local branches.</p>
                <ul>
                  {unsaved.map((u) => (
                    <li key={u.sessionId}>
                      <b>{u.title}</b>: {unsavedWorkSummary(u.unsavedWork)}
                      {u.unsavedWork.detached && u.unsavedWork.unpushedCommits > 0 && ', on no branch, so those commits will be lost'}
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <p id={`remove-${project.id}-text`}>
                Loom forgets this Project; the folder at <span className="tech">{project.checkout.path}</span> stays on disk.{' '}
                {sessions.length > 0 && (
                  <>
                    Its {count} {open > 0 && `(${open} still Working or Waiting, which are archived first) `}stay in the Archive, read-only.{' '}
                  </>
                )}
                {schedules > 0 && `Its ${countText(schedules, 'Schedule')} ${schedules === 1 ? 'is' : 'are'} deleted. `}
                {!runsHere(project) && 'Its Schedules on that machine are deleted. '}
                Adding it again offers to restore it.
              </p>
            )}
            <ErrorAlert error={error} />
            <div className="row modal-actions">
              <button ref={cancelButton} type="button" disabled={busy} onClick={cancel}>
                Cancel
              </button>
              <button type="button" className="danger" disabled={busy} onClick={() => remove(!!unsaved)}>
                {unsaved ? 'Discard and remove' : 'Remove'}
              </button>
            </div>
          </div>
        </Scrim>,
        document.body,
      )}
    </>
  );
}

function forgeLook(forge: ForgeStatus): { look: string; label: string; reason?: string } {
  if (forge.checking) return { look: 'checking', label: 'checking' };
  switch (forge.state) {
    case 'available':
      return { look: 'available', label: 'available' };
    case 'unknown':
      return { look: 'unknown', label: 'not checked' };
    case 'no-remote':
      return { look: 'local', label: 'Local only', reason: 'This checkout has no origin remote, so Forge features (issues, Merge requests, Babysit) are off.' };
    case 'unsupported':
      return { look: 'local', label: 'No Forge', reason: `origin${forge.remote ? ` (${forge.remote})` : ''} isn't on GitHub or GitLab, so Forge features (issues, Merge requests, Babysit) are off.` };
    default:
      return { look: 'off', label: 'off' };
  }
}

function ForgeCell({ forge }: { forge: ForgeStatus }) {
  const { look, label, reason } = forgeLook(forge);
  return (
    <>
      {forge.kind && (
        <div className="row">
          <ForgeMark kind={forge.kind} />
          {forge.repository && <span className="tech">{forge.repository}</span>}
        </div>
      )}
      <span className={`row fg-${look}`} title={reason} tabIndex={reason ? 0 : undefined}>
        <ForgeIcon forge={forge} />
        <span>{label}</span>
      </span>
    </>
  );
}

function ForgeIcon({ forge }: { forge: ForgeStatus }) {
  if (forge.checking) {
    return (
      <span className="spin">
        <LoaderCircle className="sm" />
      </span>
    );
  }
  switch (forge.state) {
    case 'available':
      return <CircleCheckBig className="sm" />;
    case 'unknown':
    case 'no-remote':
    case 'unsupported':
      return null;
    case 'cli-missing':
    case 'cli-outdated':
    case 'signed-out':
      return <TriangleAlert className="sm" />;
    case 'error':
      return <CircleX className="sm" />;
  }
}

function forgeNeedsFixing(forge: ForgeStatus): boolean {
  return forge.state === 'cli-missing' || forge.state === 'cli-outdated' || forge.state === 'signed-out' || forge.state === 'error';
}

function forgeOffReason(forge: ForgeStatus, environmentLabel: string): ReactNode {
  const command = forge.kind && FORGE_CLI[forge.kind];
  const cli = <span className="tech">{command}</span>;
  const recheck = 'Loom checks again whenever Projects opens.';
  switch (forge.state) {
    case 'cli-missing':
      return (
        <>
          Forge features are off: {cli} isn't installed in {environmentLabel}, or isn't on your shell's PATH. Install it, then Reload the Environment in Settings.
        </>
      );
    case 'cli-outdated':
      return (
        <>
          Forge features are off: {cli} {forge.cliVersion} is too old. Install {cli} {GLAB_MIN_VERSION} or later, then Reload the Environment in Settings.
        </>
      );
    case 'signed-out':
      return (
        <>
          Forge features are off: {cli} isn't signed in to <span className="tech">{forge.host}</span>. Run "
          <span className="tech">{`${command} auth login --hostname ${forge.host}`}</span>"; {recheck}
        </>
      );
    case 'error':
      return <ErrorText text={`Forge features are off: Loom couldn't check the Forge: ${forge.error}`} />;
    default:
      return undefined;
  }
}
