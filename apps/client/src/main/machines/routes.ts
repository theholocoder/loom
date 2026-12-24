import type { Commands, TopicParams, Topics } from '../../shared/api';
import type { CommandsWith, TopicsWith } from '../../shared/link-access';
import { machineOf, machineOfName, THIS_MACHINE, type MachineNumber } from '../../shared/machine-ids';
import {
  conversationMatch,
  each,
  environment,
  forgeItem,
  holdsNoId,
  archiveResult,
  attachmentPath,
  deleteResult,
  optionalEnvironment,
  orNull,
  panels,
  project,
  projectClone,
  removeProjectResult,
  removedProject,
  session,
  subscriptionLimits,
  terminal,
  transcriptItem,
  withId,
  withProjectId,
  withSessionId,
  type MachineIds,
  type Translate,
} from './id-translation';

type SharedCommand = CommandsWith<'session-machine'>;
type SharedTopic = TopicsWith<'session-machine'>;

export type ListTopic = Exclude<SharedTopic, keyof TopicParams>;
export type OwnedTopic = Extract<SharedTopic, keyof TopicParams>;

interface OwnerRoute<P, R> {
  to: 'owner';
  machine(params: P): MachineNumber;
  params: Translate<P>;
  result: Translate<R>;
}

export type CommandRoute<P, R> = OwnerRoute<P, R> | { to: 'list'; topic: ListTopic } | { to: 'every-machine' } | { to: 'this-machine' };

type Item<T extends ListTopic> = Topics[T][number];

export const LIST_TOPICS: { [T in ListTopic]: Translate<Item<T>> } = {
  environments: environment,
  projects: project,
  removedProjects: removedProject,
  sessions: session,
  subscriptionLimits,
};

type OwnedTopicRoute<T extends OwnedTopic> = {
  machine(params: TopicParams[T]): MachineNumber;
  params: Translate<TopicParams[T]>;
} & ({ value: Translate<Topics[T]> } | (Topics[T] extends (infer I)[] ? { item: Translate<I> } : never));

const ofSession = { machine: ({ sessionId }: { sessionId: number }) => machineOf(sessionId), params: withSessionId };

export const OWNED_TOPICS: { [T in OwnedTopic]: OwnedTopicRoute<T> } = {
  transcript: { ...ofSession, item: transcriptItem },
  subagentTranscript: { ...ofSession, item: transcriptItem },
  agentRun: { ...ofSession, value: holdsNoId },
  subagents: { ...ofSession, value: holdsNoId },
  agentCommands: { ...ofSession, value: holdsNoId },
  panels: { ...ofSession, value: panels },
  reviewThreads: { ...ofSession, value: holdsNoId },
  terminals: { ...ofSession, item: terminal },
  terminalOutput: { machine: ({ id }) => machineOf(id), params: withId, value: holdsNoId },
  servers: { ...ofSession, value: holdsNoId },
  projectClone: { machine: ({ id }) => machineOfName(id), params: (value, ids) => ({ id: ids.name(value.id) }), value: projectClone },
};

function byId<P extends { id: number }, R>(result: Translate<R>, params: Translate<P> = withId): OwnerRoute<P, R> {
  return { to: 'owner', machine: ({ id }) => machineOf(id), params, result };
}

function byEnvironment<P extends { environmentId?: string }, R>(params: Translate<P>, result: Translate<R>): OwnerRoute<P, R> {
  return { to: 'owner', machine: ({ environmentId }) => machineOfName(environmentId ?? ''), params, result };
}

function byForgeItem<R>(): OwnerRoute<Commands['forge.issue']['params'], R> {
  return { to: 'owner', machine: ({ account }) => machineOfName(account.environmentId), params: forgeItem, result: holdsNoId };
}

const withName = <P extends { id: string }>(value: P, ids: MachineIds): P => ({ ...value, id: ids.name(value.id) });

function byName<P extends { id: string }, R>(result: Translate<R>): OwnerRoute<P, R> {
  return { to: 'owner', machine: ({ id }) => machineOfName(id), params: withName, result };
}

const withAttachments = <P extends { attachments?: Commands['sessions.send']['params']['attachments'] }>(value: P, ids: MachineIds): P => (value.attachments ? { ...value, attachments: each(attachmentPath)(value.attachments, ids) } : value);

const newSession: OwnerRoute<Commands['sessions.create']['params'], Commands['sessions.create']['result']> = {
  to: 'owner',
  machine: ({ projectId }) => machineOf(projectId),
  params: (value, ids) => ({ ...withAttachments(withProjectId(value, ids), ids), ...(value.fork && { fork: withSessionId(value.fork, ids) }) }),
  result: session,
};

export const COMMAND_ROUTES: { [C in SharedCommand]: CommandRoute<Commands[C]['params'], Commands[C]['result']> } = {
  'environments.list': { to: 'list', topic: 'environments' },
  'environments.detect': { to: 'this-machine' },
  'environments.start': byName(holdsNoId),
  'environments.reload': byName(holdsNoId),
  'projects.list': { to: 'list', topic: 'projects' },
  'projects.link': byEnvironment((value, ids) => ({ ...optionalEnvironment(value, ids), ...(value.restore !== undefined && { restore: ids.id(value.restore) }) }), project),
  'projects.restorable': byEnvironment(optionalEnvironment, orNull(withId)),
  'projects.cloneSource': byId(holdsNoId),
  'projects.ignoredFiles': byId(holdsNoId),
  'projects.readIgnoredFile': byId(holdsNoId),
  'projects.cloneFolder': byEnvironment(optionalEnvironment, holdsNoId),
  'projects.clone': byEnvironment((value, ids) => withName(optionalEnvironment(value, ids), ids), holdsNoId),
  'projects.writeClonedFile': byName(holdsNoId),
  'projects.finishClone': byName(holdsNoId),
  'projects.cancelClone': byName(holdsNoId),
  'projects.remove': byId(removeProjectResult),
  'projects.setBranchPrefix': byId(project),
  'projects.edit': byId(project),
  'projects.avatarImage': byId(holdsNoId),
  'projects.issues': byId(holdsNoId),
  'projects.branches': byId(holdsNoId),
  'forge.myMergeRequests': { to: 'this-machine' },
  'forge.mergeRequest': byForgeItem(),
  'forge.mergeRequestTimeline': byForgeItem(),
  'forge.mergeRequestDiff': byForgeItem(),
  'forge.myIssues': { to: 'this-machine' },
  'forge.issue': byForgeItem(),
  'forge.issueTimeline': byForgeItem(),
  'projects.check': { to: 'every-machine' },
  'projects.initGit': byId(project),
  'projects.models': byId(holdsNoId),
  'projects.primaryAgents': byId(holdsNoId),
  'projects.commands': byId(holdsNoId),
  'projects.subagentTypes': byId(holdsNoId),
  'projects.files': byId(holdsNoId),
  'sessions.check': { to: 'every-machine' },
  'sessions.list': { to: 'list', topic: 'sessions' },
  'sessions.searchConversations': { to: 'owner', machine: ({ machine }) => machine ?? THIS_MACHINE, params: ({ words }) => ({ words }), result: each(conversationMatch) },
  'sessions.create': newSession,
  'sessions.start': newSession,
  'sessions.discardSetup': byId(holdsNoId),
  'sessions.send': byId(holdsNoId, (value, ids) => withAttachments(withId(value, ids), ids)),
  'sessions.page': byId(holdsNoId),
  'sessions.pageSource': byId(holdsNoId),
  'attachments.upload': { to: 'this-machine' },
  'sessions.attachment': byId(holdsNoId),
  'sessions.attachmentPath': byId((path, ids) => ids.name(path)),
  'sessions.agentImage': byId(holdsNoId),
  'sessions.subagentTypes': byId(holdsNoId),
  'sessions.files': byId(holdsNoId),
  'sessions.skill': byId(holdsNoId),
  'sessions.stop': byId(holdsNoId),
  'sessions.runUserCommand': byId(holdsNoId),
  'sessions.stopUserCommand': byId(holdsNoId),
  'sessions.holdUserCommand': byId(holdsNoId),
  'sessions.sendUserCommands': byId(holdsNoId),
  'sessions.stopSubagent': byId(holdsNoId),
  'sessions.removeQueued': byId(holdsNoId),
  'sessions.editQueued': byId(holdsNoId),
  'sessions.sendNow': byId(holdsNoId),
  'sessions.setModel': byId(holdsNoId),
  'sessions.steer': byId(holdsNoId),
  'sessions.archive': byId(archiveResult),
  'sessions.unarchive': byId(holdsNoId),
  'sessions.delete': byId(deleteResult),
  'sessions.unsavedWork': byId(holdsNoId),
  'sessions.stopServers': byId(holdsNoId),
  'sessions.worktreeServers': byId(holdsNoId),
  'sessions.requestMergeRequest': byId(holdsNoId),
  'sessions.fixMergeRequest': byId(holdsNoId),
  'sessions.linkMergeRequest': byId(holdsNoId),
  'sessions.mergeRequest': byId(holdsNoId),
  'sessions.mergeRequestTimeline': byId(holdsNoId),
  'sessions.mergeRequestDiff': byId(holdsNoId),
  'sessions.squashAndMerge': byId(holdsNoId),
  'sessions.sendFeedback': byId(holdsNoId),
  'sessions.endedBranch': byId(holdsNoId),
  'sessions.deleteEndedBranch': byId(holdsNoId),
  'sessions.replyToReviewThread': byId(holdsNoId),
  'sessions.resolveReviewThread': byId(holdsNoId),
  'sessions.setBabysitting': byId(holdsNoId),
  'sessions.setAutoPrompt': byId(holdsNoId),
  'sessions.setAutoMerge': byId(holdsNoId),
  'sessions.diff': byId(holdsNoId),
  'sessions.diffFingerprint': byId(holdsNoId),
  'sessions.diffBases': byId(holdsNoId),
  'sessions.setDiffBase': byId(holdsNoId),
  'sessions.diffFile': byId(holdsNoId),
  'sessions.retry': byId(holdsNoId),
  'sessions.continue': byId(holdsNoId),
  'sessions.continueAtReset': byId(holdsNoId),
  'sessions.answer': byId(holdsNoId),
  'sessions.trust': byId(holdsNoId),
  'sessions.approve': byId(holdsNoId),
  'terminals.open': { to: 'owner', machine: ({ sessionId }) => machineOf(sessionId), params: withSessionId, result: terminal },
  'terminals.write': byId(holdsNoId),
  'terminals.resize': byId(holdsNoId),
  'terminals.ack': byId(holdsNoId),
  'terminals.close': byId(holdsNoId),
  'sessions.rename': byId(holdsNoId),
  'sessions.linkIssue': byId(holdsNoId),
  'sessions.unlinkIssue': byId(holdsNoId),
  'sessions.issue': byId(holdsNoId),
  'sessions.issueTimeline': byId(holdsNoId),
  'sessions.setPanels': byId(holdsNoId, (value, ids) => ({ ...withId(value, ids), panels: panels(value.panels, ids) })),
  'sessions.setUnread': byId(holdsNoId),
  'sessions.snooze': byId(holdsNoId),
  'sessions.pin': byId(holdsNoId),
};

type UnavailableCommand = CommandsWith<'unavailable'>;

const WITH_NO_OWNER = () => THIS_MACHINE;
const ownerOfId = ({ id }: { id: number }) => machineOf(id);

export const UNAVAILABLE_COMMANDS: { [C in UnavailableCommand]: (params: Commands[C]['params']) => MachineNumber } = {
  'projects.chooseAvatarImage': ownerOfId,
  'browser.open': ownerOfId,
  'browser.reload': ownerOfId,
  'browser.control': ownerOfId,
  'browser.scroll': ownerOfId,
  'browser.pointAt': ownerOfId,
  'browser.pick': ownerOfId,
  'browser.answer': ownerOfId,
  'browser.resize': ownerOfId,
  'browser.place': ownerOfId,
  'browser.still': ownerOfId,
  'browser.clearData': WITH_NO_OWNER,
  'sessions.openInEditor': ownerOfId,
  'sessions.openInTerminal': ownerOfId,
  'usage.dashboard': WITH_NO_OWNER,
  'usage.read': WITH_NO_OWNER,
  'usage.models': WITH_NO_OWNER,
  'database.restoreLatestSnapshot': WITH_NO_OWNER,
};

type UnavailableTopic = TopicsWith<'unavailable'>;

export const UNAVAILABLE_TOPICS: { [T in UnavailableTopic]: (params: T extends keyof TopicParams ? TopicParams[T] : void) => MachineNumber } = {
  browserPage: ({ sessionId }) => machineOf(sessionId),
  database: WITH_NO_OWNER,
  usage: WITH_NO_OWNER,
};
