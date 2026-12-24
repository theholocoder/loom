import type { ArchiveResult, Checkout, ConversationMatch, DeleteResult, EnvironmentStatus, ForgeItemRef, NewAttachment, Project, RemovedProject, RemoveProjectResult, Session, SubscriptionLimits, TerminalInfo, TranscriptItem, UnsavedSession } from '../../shared/api';
import type { ProjectClone } from '../../shared/clones';
import { UserError } from '../../shared/errors';
import { idOnMachine, isOwnId, machineOf, machineOfName, nameOnMachine, ownIdOf, ownNameOf, type MachineNumber } from '../../shared/machine-ids';
import { PANEL_AREAS, terminalOf, terminalPanel, type PanelAreaState, type PanelId, type PanelStackState, type SessionPanels } from '../../shared/panels';

export interface MachineIds {
  id(id: number): number;
  name(name: string): string;
}

export type Translate<T> = (value: T, ids: MachineIds) => T;

export function idsHere(machine: MachineNumber): MachineIds {
  const id = (id: number) => {
    if (!isOwnId(id)) throw new Error('a linked machine sent an id that is not one of its own');
    return idOnMachine(machine, id);
  };
  return { id, name: (name) => nameOnMachine(machine, name) };
}

export function idsOnOwner(machine: MachineNumber): MachineIds {
  const check = (named: MachineNumber) => {
    if (named !== machine) throw new UserError("Loom can't use a Session, a Project or a file of one machine in a Session on another.");
  };
  return {
    id: (id) => {
      check(machineOf(id));
      return ownIdOf(id);
    },
    name: (name) => {
      check(machineOfName(name));
      return ownNameOf(name);
    },
  };
}

export const holdsNoId = <T>(value: T): T => value;

export function each<T>(translate: Translate<T>): Translate<T[]> {
  return (list, ids) => list.map((item) => translate(item, ids));
}

export function orNull<T>(translate: Translate<T>): Translate<T | null> {
  return (value, ids) => (value === null ? null : translate(value, ids));
}

export const withId = <T extends { id: number }>(value: T, ids: MachineIds): T => ({ ...value, id: ids.id(value.id) });

export const withSessionId = <T extends { sessionId: number }>(value: T, ids: MachineIds): T => ({ ...value, sessionId: ids.id(value.sessionId) });

export const withProjectId = <T extends { projectId: number }>(value: T, ids: MachineIds): T => ({ ...value, projectId: ids.id(value.projectId) });

export const session: Translate<Session> = (value, ids) => ({
  ...value,
  id: ids.id(value.id),
  projectId: ids.id(value.projectId),
  ...(value.parentId !== undefined && { parentId: ids.id(value.parentId) }),
  ...(value.treeId !== undefined && { treeId: ids.id(value.treeId) }),
  ...(value.scheduleId !== undefined && { scheduleId: ids.id(value.scheduleId) }),
});

const checkout: Translate<Checkout> = (value, ids) => ({ ...value, environmentId: ids.name(value.environmentId) });

export const project: Translate<Project> = (value, ids) => ({ ...value, id: ids.id(value.id), checkout: checkout(value.checkout, ids) });

export const projectClone: Translate<ProjectClone> = (value, ids) => (value.state === 'done' ? { ...value, projectId: ids.id(value.projectId) } : value);

export const removedProject: Translate<RemovedProject> = withId;

export const environment: Translate<EnvironmentStatus> = (value, ids) => ({ ...value, id: ids.name(value.id) });

export const subscriptionLimits: Translate<SubscriptionLimits> = (value, ids) => ({ ...value, environmentId: ids.name(value.environmentId) });

export const conversationMatch: Translate<ConversationMatch> = withId;

export const terminal: Translate<TerminalInfo> = (value, ids) => withSessionId(withId(value, ids), ids);

export const forgeItem: Translate<ForgeItemRef> = (value, ids) => ({ ...value, account: { ...value.account, environmentId: ids.name(value.account.environmentId) } });

export const optionalEnvironment = <T extends { environmentId?: string }>(value: T, ids: MachineIds): T => ({ ...value, ...(value.environmentId !== undefined && { environmentId: ids.name(value.environmentId) }) });

export const attachmentPath: Translate<NewAttachment> = (value, ids) => ('path' in value ? { ...value, path: ids.name(value.path) } : value);

const unsavedSessions: Translate<UnsavedSession[]> = each(withSessionId);

export const archiveResult: Translate<ArchiveResult> = (value, ids) => (!value.archived && value.heldBack ? { ...value, heldBack: unsavedSessions(value.heldBack, ids) } : value);

export const deleteResult: Translate<DeleteResult> = (value, ids) => (!value.deleted && value.heldBack ? { ...value, heldBack: unsavedSessions(value.heldBack, ids) } : value);

export const removeProjectResult: Translate<RemoveProjectResult> = (value, ids) => (value.removed ? value : { ...value, unsaved: unsavedSessions(value.unsaved, ids) });

const panel: Translate<PanelId> = (value, ids) => {
  const id = terminalOf(value);
  return id === undefined ? value : terminalPanel(ids.id(id));
};

const panelStack = <S extends PanelStackState>(value: S, ids: MachineIds): S => ({ ...value, panels: each(panel)(value.panels, ids), shown: orNull(panel)(value.shown, ids) });

const panelArea: Translate<PanelAreaState> = (value, ids) => ({ ...panelStack(value, ids), ...(value.second && { second: panelStack(value.second, ids) }) });

export const panels: Translate<SessionPanels> = (value, ids) => Object.fromEntries(PANEL_AREAS.map((area) => [area, panelArea(value[area], ids)])) as SessionPanels;

type Kind = TranscriptItem['kind'];

const TRANSCRIPT_ITEMS: { [K in Kind]: Translate<Extract<TranscriptItem, { kind: K }>> } = {
  user: (item, ids) => (item.notifications ? { ...item, notifications: item.notifications.map((notification) => withSessionId(notification, ids)) } : item),
  'session-ask': withSessionId,
  forked: withSessionId,
  agent: holdsNoId,
  plan: holdsNoId,
  compaction: holdsNoId,
  thinking: holdsNoId,
  tool: holdsNoId,
  question: holdsNoId,
  trust: holdsNoId,
  approval: holdsNoId,
  error: holdsNoId,
  interruption: holdsNoId,
  'user-command': holdsNoId,
  model: holdsNoId,
  html: holdsNoId,
  'merge-request': holdsNoId,
  'merge-request-refused': holdsNoId,
  'issue-refused': holdsNoId,
  feedback: holdsNoId,
  'feedback-info': holdsNoId,
  'auto-archived': holdsNoId,
  'model-gone': holdsNoId,
  'notifications-paused': holdsNoId,
  'merge-request-ended': holdsNoId,
};

export const transcriptItem: Translate<TranscriptItem> = (item, ids) => (Object.hasOwn(TRANSCRIPT_ITEMS, item.kind) ? (TRANSCRIPT_ITEMS[item.kind] as Translate<TranscriptItem>)(item, ids) : item);
