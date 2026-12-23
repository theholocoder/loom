import { Bot, Check, CodeXml, Copy, Folder, FolderCode, GitBranch, Hash, Info, SquareTerminal, TriangleAlert } from 'lucide-react';
import type { ReactNode, RefObject } from 'react';
import { APPROVAL_MODES, modelNameIn, primaryAgentName, usesGit, type EnvironmentStatus, type Project, type Session } from '../shared/api';
import { NATIVE_ENVIRONMENT_ID } from '../shared/environment-ids';
import { ownNameOf } from '../shared/machine-ids';
import { useApi, useTopic } from './api';
import { attempt } from './attempt';
import { RemovedTag, useRemovedProject } from './Archive';
import { baseName } from '../shared/paths';
import { copyable } from './ContextMenu';
import { useCopy } from './copy';
import { onSameMachine, runsHere, useMachineRunning } from './machines';
import { DetailsRow } from './DetailsRow';
import { defaultModelOf, listedModels, ModelName } from './ModelPicker';
import { primaryAgentOf, useSessionModels, useSessionPrimaryAgents } from './checkout';
import { Popover } from './Popover';

const DETAILS_MAX_HEIGHT = 640;

export function openable(session: Session): boolean {
  return runsHere(session) && session.status !== 'archived' && !session.worktreeMissing;
}

export function SessionDetails({ session, project, anchor, onClose, onError }: { session: Session; project: Project | undefined; anchor: RefObject<HTMLElement | null>; onClose: () => void; onError: (message: string | undefined) => void }) {
  const api = useApi();
  const environment = useTopic('environments')?.find((e) => e.id === project?.checkout.environmentId);
  const machine = useMachineRunning(session.id);
  const removedProject = useRemovedProject(session.projectId);
  const run = (command: 'sessions.openInEditor' | 'sessions.openInTerminal') => attempt(onError, () => api.invoke(command, { id: session.id }));
  const model = session.model ?? session.agentConfig?.model;
  const models = listedModels(useSessionModels(session, project?.id).listed);
  const agentDefault = session.model === undefined ? (session.agentConfig?.model ?? defaultModelOf(models)?.id) : undefined;
  const shownModel = agentDefault ?? model;
  const effort = session.effort ?? session.agentConfig?.effort;
  const primaryAgent = primaryAgentOf(session);
  const primaryAgents = useSessionPrimaryAgents(session, project?.id).offered;
  const { workingCopy } = session;
  const hasGit = usesGit(session, project);
  const sessions = useTopic('sessions');
  const worktreeRemoved =
    workingCopy.kind === 'worktree' &&
    session.status === 'archived' &&
    !sessions?.some((s) => s.id !== session.id && onSameMachine(s, session) && s.status !== 'archived' && s.workingCopy.kind === 'worktree' && s.workingCopy.path === workingCopy.path);

  return (
    <Popover anchor={anchor} role="dialog" label="Session details" className="details" maxHeight={DETAILS_MAX_HEIGHT} onClose={onClose}>
      <h4 tabIndex={-1} data-autofocus>
        <Info className="sm" />
        Session details
      </h4>
      <div className="details-actions">
        {openable(session) && (
          <>
            <QuickAction label="Open in editor" icon={<CodeXml className="sm" />} onClick={() => run('sessions.openInEditor')}>
              Editor
            </QuickAction>
            <QuickAction label="Open in terminal" icon={<SquareTerminal className="sm" />} onClick={() => run('sessions.openInTerminal')}>
              Terminal
            </QuickAction>
          </>
        )}
        <QuickCopy text={workingCopy.path} label="Copy path">
          Path
        </QuickCopy>
        {session.agentSessionId && (
          <QuickCopy text={session.agentSessionId} label="Copy agent session id">
            Session id
          </QuickCopy>
        )}
      </div>
      <ul className="details-list">
        <DetailsRow
          label="Project"
          Icon={Folder}
          title={
            <>
              <span className="ellipsis">{project?.name ?? removedProject?.name ?? 'Unknown'}</span>
              {removedProject && <RemovedTag />}
            </>
          }
          facts={[machine?.name, environmentText(environment), project?.forge.repository].filter(Boolean).join(' · ')}
        />
        {hasGit && (
          <DetailsRow
            label="Branch"
            Icon={GitBranch}
            title={
              session.branch ? (
                <span className="tech ellipsis" title={session.branch} {...copyable('branch name', session.branch)}>
                  {session.branch}
                </span>
              ) : (
                <span className="muted">Not known yet</span>
              )
            }
            facts="Branch"
          >
            {session.branch && <CopyAction text={session.branch} label="Copy branch name" />}
          </DetailsRow>
        )}
        <DetailsRow
          label="Working copy"
          Icon={FolderCode}
          title={<WorkingCopyPath workingCopy={workingCopy} />}
          facts={
            <>
              {hasGit ? WORKING_COPY_KINDS[workingCopy.kind] : 'Folder'}
              {worktreeRemoved && (removedProject ? ' · Removed on archiving.' : ' · Removed on archiving; made again here when the Session reopens.')}
            </>
          }
        />
        <DetailsRow
          label="Agent"
          Icon={Bot}
          title={
            <>
              {shownModel ? <ModelName id={shownModel} name={modelNameIn(models, shownModel)} /> : <span>Default model</span>}
              {agentDefault && <span className="details-note">the agent's default</span>}
            </>
          }
          facts={[
            session.agent,
            primaryAgent !== undefined && `${primaryAgentName(primaryAgents, primaryAgent)} agent`,
            `${effort ?? 'default'} effort`,
            APPROVAL_MODES[session.fullAccess ? 'full' : 'supervised'].label,
          ]
            .filter(Boolean)
            .join(' · ')}
        />
        <DetailsRow
          label="Agent session"
          Icon={Hash}
          title={
            session.agentSessionId ? (
              <span className="tech ellipsis" title={session.agentSessionId}>
                {session.agentSessionId}
              </span>
            ) : (
              <span className="muted">Not started yet</span>
            )
          }
          facts="Agent session"
        />
      </ul>
    </Popover>
  );
}

const WORKING_COPY_KINDS: Record<Session['workingCopy']['kind'], string> = { worktree: 'Worktree', checkout: 'Checkout' };

function WorkingCopyPath({ workingCopy: { kind, path } }: { workingCopy: Session['workingCopy'] }) {
  const name = baseName(path);
  return (
    <span className="tech details-path" title={path} {...copyable(kind === 'worktree' ? 'worktree path' : 'path', path)}>
      <span className="ellipsis details-folder">{path.slice(0, path.length - name.length)}</span>
      <span className="ellipsis" {...(kind === 'worktree' ? copyable('worktree name', name) : {})}>
        {name}
      </span>
    </span>
  );
}

function environmentText(environment: EnvironmentStatus | undefined): string {
  if (!environment) return 'Unknown';
  const os = environment.bridge?.os;
  return ownNameOf(environment.id) === NATIVE_ENVIRONMENT_ID && os ? `${environment.label} (${osName(os)})` : environment.label;
}

function osName(os: string): string {
  return ({ linux: 'Linux', darwin: 'macOS', windows: 'Windows' } as Record<string, string>)[os] ?? os;
}

export function IconAction({ label, icon, onClick }: { label: string; icon: ReactNode; onClick: () => void }) {
  return (
    <button className="icon-btn sm" type="button" title={label} aria-label={label} onClick={onClick}>
      {icon}
    </button>
  );
}

export function CopyAction({ text, label }: { text: string; label: string }) {
  const { said, icon, copy } = useCopyButton(text, label);
  return <IconAction label={said} icon={icon} onClick={copy} />;
}

function QuickAction({ label, icon, onClick, children }: { label: string; icon: ReactNode; onClick: () => void; children: ReactNode }) {
  return (
    <button className="sm" type="button" title={label} aria-label={label} onClick={onClick}>
      {icon}
      {children}
    </button>
  );
}

function QuickCopy({ text, label, children }: { text: string; label: string; children: ReactNode }) {
  const { said, icon, copy } = useCopyButton(text, label);
  return (
    <QuickAction label={said} icon={icon} onClick={copy}>
      {children}
    </QuickAction>
  );
}

function useCopyButton(text: string, label: string): { said: string; icon: ReactNode; copy: () => void } {
  const { outcome, copy } = useCopy(text);
  if (outcome === 'copied') return { said: 'Copied', icon: <Check className="sm" />, copy };
  if (outcome === 'failed') return { said: 'Copy failed', icon: <TriangleAlert className="sm" />, copy };
  return { said: label, icon: <Copy className="sm" />, copy };
}
