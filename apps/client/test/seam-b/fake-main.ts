import { ownLocale } from '../../src/shared/dates';
import { usesGit, type CommandName, type Settings, Commands, LoomApi, TopicArgs, TopicName, Topics, type UsageDashboard, type UsageRange } from '../../src/shared/api';
import { DEFAULT_SETTINGS, SETTINGS_COMMANDS, type SettingsContext } from '../../src/shared/settings';
import { servedPanels, type SessionPanels } from '../../src/shared/panels';

export function emptyDashboard(days: UsageRange): UsageDashboard {
  const perDay = Array.from({ length: days }, (_, i) => {
    const day = new Date(2026, 10, 5 - (days - 1 - i));
    return { day: `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`, tokens: 0, byPlace: {} };
  });
  return {
    days,
    perDay,
    tokens: 0,
    cost: { reported: 0, estimated: 0, apiEquivalent: 0, unknownTokens: 0 },
    plans: [],
    sessionsStarted: 0,
    outsideConversationsStarted: 0,
    mergeRequestsMerged: 0,
    perPlace: [],
    perModel: [],
    mix: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
    outcomes: { merged: 0, closed: 0, archived: 0, open: 0, stuck: 0 },
    topSessions: [],
  };
}

export const SHOWN_PANELS: SessionPanels = { side: { panels: ['changes'], shown: 'changes', open: true }, dock: { panels: [], shown: null, open: false } };

export const HIDDEN_PANELS: SessionPanels = { side: { panels: ['changes'], shown: 'changes', open: false }, dock: { panels: [], shown: null, open: false } };

type Handlers = { [C in CommandName]: (params: Commands[C]['params']) => Commands[C]['result'] | Promise<Commands[C]['result']> };

type PlainTopics = Pick<Topics, 'environments' | 'projects' | 'removedProjects' | 'settings' | 'sessions' | 'database' | 'openSession' | 'update' | 'about' | 'usage' | 'subscriptionLimits' | 'leftoverWorktrees' | 'cleanupNotice' | 'nestedSessionAction' | 'agentRecovered' | 'schedules' | 'machines' | 'machinesInView' | 'clones'>;

const EMPTY: { [T in TopicName]: Topics[T] } = {
  environments: [],
  projects: [],
  removedProjects: [],
  settings: DEFAULT_SETTINGS,
  sessions: [],
  transcript: [],
  agentRun: null,
  subagents: [],
  agentCommands: null,
  subagentTranscript: [],
  panels: SHOWN_PANELS,
  reviewThreads: [],
  terminals: [],
  terminalOutput: { data: new Uint8Array() },
  browserPage: null,
  servers: [],
  database: { state: 'ok' },
  openSession: null,
  update: { state: 'none' },
  about: { version: '1.1.0', updated: false },
  usage: { counting: false, revision: 0 },
  subscriptionLimits: [],
  leftoverWorktrees: [],
  cleanupNotice: null,
  nestedSessionAction: null,
  agentRecovered: null,
  schedules: [],
  machines: { access: { on: false, name: 'workstation', port: 24618, addresses: [], code: null }, linked: [] },
  machinesInView: [],
  clones: [],
  projectClone: { state: 'gone' },
};

export class FakeMain implements LoomApi {
  private values = new Map<string, unknown>();
  private listeners = new Map<string, Set<(value: never) => void>>();
  readonly invoked: Array<{ command: CommandName; params: unknown }> = [];
  readonly paths = new Map<File, string>();
  pathOf = (file: File) => this.paths.get(file) ?? '';
  private handlers: Handlers;

  constructor(initial: Partial<PlainTopics> = {}, handlers: Partial<Handlers> = {}) {
    for (const [topic, value] of Object.entries(initial)) this.values.set(key(topic as TopicName, []), value);
    this.handlers = {
      'environments.list': () => this.value('environments'),
      'environments.detect': () => {},
      'environments.reload': () => {},
      'environments.start': () => {},
      'links.open': () => {},
      'dialogs.chooseFolder': () => null,
      'projects.list': () => this.value('projects'),
      'projects.link': () => {
        throw new Error('projects.link is not scripted');
      },
      'projects.restorable': () => null,
      'projects.remove': () => ({ removed: true }),
      'projects.setBranchPrefix': ({ id }) => this.value('projects').find((p) => p.id === id)!,
      'projects.edit': ({ id, name, color, avatar, avatarImage, defaultAgent, defaultModel, defaultWorkingCopy, offDashboard, defaultBranch, delegationInstructions, worktreeScript }) => {
        const projects = this.value('projects').map((p) => {
          if (p.id !== id) return p;
          const { avatar: _avatar, avatarImage: _image, defaultModel: _model, defaultWorkingCopy: _workingCopy, offDashboard: _off, defaultBranch: _branch, delegationInstructions: _instructions, worktreeScript: _script, ...rest } = p;
          const nextImage = avatarImage === null ? undefined : p.avatarImage;
          const nextWorkingCopy = defaultWorkingCopy === undefined ? p.defaultWorkingCopy : defaultWorkingCopy;
          const nextOff = offDashboard === undefined ? p.offDashboard : offDashboard;
          const nextAvatar = avatar === undefined ? p.avatar : (avatar ?? undefined);
          const otherAgent = defaultAgent !== undefined && defaultAgent !== p.defaultAgent;
          const nextModel = defaultModel === undefined ? (otherAgent ? undefined : p.defaultModel) : (defaultModel ?? undefined);
          const nextBranch = defaultBranch === undefined ? p.defaultBranch : defaultBranch?.trim() || undefined;
          const nextInstructions = delegationInstructions === undefined ? p.delegationInstructions : delegationInstructions?.trim() || undefined;
          const nextScript = worktreeScript === undefined ? p.worktreeScript : worktreeScript?.trim() || undefined;
          return {
            ...rest,
            ...(name !== undefined && { name: name.trim() }),
            ...(color && { color }),
            ...(defaultAgent !== undefined && { defaultAgent }),
            ...(nextAvatar && { avatar: nextAvatar }),
            ...(nextImage && { avatarImage: nextImage }),
            ...(nextModel && { defaultModel: nextModel }),
            ...(nextWorkingCopy && nextWorkingCopy !== 'worktree' && { defaultWorkingCopy: nextWorkingCopy }),
            ...(nextOff && { offDashboard: true as const }),
            ...(nextBranch && { defaultBranch: nextBranch }),
            ...(nextInstructions && { delegationInstructions: nextInstructions }),
            ...(nextScript && { worktreeScript: nextScript }),
          };
        });
        this.publish('projects', projects);
        return projects.find((p) => p.id === id)!;
      },
      'projects.chooseAvatarImage': () => null,
      'projects.avatarImage': () => null,
      'projects.issues': () => [],
      'forge.myMergeRequests': () => ({ accounts: [], mergeRequests: [], failures: [] }),
      'forge.mergeRequest': () => {
        throw new Error('forge.mergeRequest is not scripted');
      },
      'forge.mergeRequestTimeline': () => ({ entries: [] }),
      'forge.issueTimeline': () => ({ entries: [] }),
      'sessions.mergeRequestTimeline': () => ({ entries: [] }),
      'sessions.issueTimeline': () => ({ entries: [] }),
      'forge.mergeRequestDiff': () => {
        throw new Error('forge.mergeRequestDiff is not scripted');
      },
      'forge.myIssues': () => ({ accounts: [], issues: [], failures: [] }),
      'forge.issue': () => {
        throw new Error('forge.issue is not scripted');
      },
      'projects.initGit': () => {
        throw new Error('projects.initGit is not scripted');
      },
      'projects.branches': () => ({ defaultBase: { name: 'main', remote: true }, bases: [{ name: 'main', remote: true }], existing: [], worktrees: [] }),
      'projects.check': () => {},
      'projects.models': () => [],
      'projects.primaryAgents': () => [],
      'projects.commands': () => [],
      'projects.subagentTypes': () => [],
      'sessions.subagentTypes': () => [],
      'projects.files': () => [],
      'sessions.files': () => [],
      'sessions.skill': () => ({ inCall: true }),
      'sessions.page': () => '',
      'sessions.pageSource': () => '',
      'attachments.upload': () => {
        throw new Error('attachments.upload is not scripted');
      },
      'sessions.attachmentPath': () => {
        throw new Error('sessions.attachmentPath is not scripted');
      },
      'sessions.attachment': () => {
        throw new Error('sessions.attachment is not scripted');
      },
      'sessions.agentImage': () => {
        throw new Error('sessions.agentImage is not scripted');
      },
      'sessions.check': () => {},
      'sessions.linkIssue': () => {},
      'sessions.unlinkIssue': () => {},
      'sessions.issue': () => {
        throw new Error('sessions.issue is not scripted');
      },
      ...this.settingsCommands(),
      'settings.systemLocale': ownLocale,
      'window.showing': () => {},
      'sessions.list': () => this.value('sessions'),
      'sessions.create': () => {
        throw new Error('sessions.create is not scripted');
      },
      'sessions.start': () => {
        throw new Error('sessions.start is not scripted');
      },
      'sessions.discardSetup': () => {},
      'sessions.send': () => ({ sent: true }),
      'sessions.stop': () => {},
      'sessions.stopSubagent': () => {},
      'sessions.removeQueued': () => {},
      'sessions.editQueued': () => {},
      'sessions.sendNow': () => {},
      'sessions.steer': () => {},
      'sessions.setModel': () => {},
      'sessions.archive': () => ({ archived: true }),
      'sessions.unarchive': () => ({ reopened: true }),
      'sessions.delete': () => ({ deleted: true }),
      'sessions.unsavedWork': () => null,
      'sessions.stopServers': () => {},
      'sessions.worktreeServers': () => [],
      'sessions.requestMergeRequest': () => {},
      'sessions.fixMergeRequest': () => {},
      'sessions.linkMergeRequest': () => {},
      'sessions.mergeRequest': () => {
        throw new Error('sessions.mergeRequest is not scripted');
      },
      'sessions.mergeRequestDiff': () => {
        throw new Error('sessions.mergeRequestDiff is not scripted');
      },
      'sessions.squashAndMerge': () => {
        throw new Error('sessions.squashAndMerge is not scripted');
      },
      'sessions.replyToReviewThread': () => {},
      'sessions.resolveReviewThread': () => {},
      'sessions.sendFeedback': () => {},
      'sessions.endedBranch': () => ({ state: 'kept', unpushedCommits: 0 }),
      'sessions.deleteEndedBranch': () => {},
      'sessions.setAutoPrompt': () => {},
      'sessions.setAutoMerge': () => {},
      'sessions.setBabysitting': () => {},
      'sessions.setUnread': () => true,
      'sessions.snooze': () => {},
      'sessions.pin': () => {},
      'sessions.rename': () => {},
      'sessions.searchConversations': () => [],
      'sessions.setPanels': ({ id, panels }) => this.publish('panels', panels, { sessionId: id }),
      'sessions.openInEditor': () => {},
      'sessions.openInTerminal': () => {},
      'terminals.open': () => {
        throw new Error('terminals.open is not scripted');
      },
      'terminals.write': () => {},
      'terminals.resize': () => {},
      'terminals.ack': () => {},
      'terminals.close': () => {},
      'sessions.diff': () => ({ available: false, reason: 'No diff available' }),
      'sessions.diffFile': () => ({ text: '', truncated: false }),
      'sessions.diffFingerprint': () => '',
      'sessions.diffBases': () => [],
      'sessions.setDiffBase': () => {},
      'sessions.retry': () => {},
      'sessions.continue': () => {},
      'sessions.continueAtReset': () => {},
      'sessions.answer': () => {},
      'sessions.runUserCommand': () => {},
      'sessions.stopUserCommand': () => {},
      'sessions.holdUserCommand': () => {},
      'sessions.sendUserCommands': () => {},
      'sessions.trust': () => {},
      'sessions.approve': () => {},
      'usage.dashboard': ({ days }) => emptyDashboard(days),
      'usage.read': () => {},
      'usage.models': () => [],
      'database.restoreLatestSnapshot': () => {},
      'update.status': () => this.value('update'),
      'update.restart': () => {},
      'browser.open': () => {},
      'browser.reload': () => {},
      'browser.control': () => {},
      'browser.scroll': () => {},
      'browser.pointAt': () => null,
      'browser.pick': () => null,
      'browser.answer': () => {},
      'browser.resize': () => {},
      'browser.place': () => {},
      'browser.still': () => new Uint8Array([1]),
      'browser.clearData': () => {},
      'about.dismissUpdated': () => this.publish('about', { ...this.value('about'), updated: false }),
      'feedback.send': () => {},
      'worktrees.findLeftovers': () => this.value('leftoverWorktrees'),
      'worktrees.removeLeftover': () => ({ removed: true }),
      'schedules.create': (draft) => ({ ...draft, id: 1, paused: false }),
      'schedules.edit': (schedule) => ({ ...schedule, paused: false }),
      'schedules.setPaused': () => {},
      'schedules.runNow': () => {
        throw new Error('schedules.runNow is not scripted');
      },
      'schedules.delete': () => {},
      'machines.setAccess': () => {},
      'machines.setPort': () => {},
      'machines.renameThis': ({ name }) => name,
      'machines.newCode': () => {},
      'machines.link': () => {},
      'machines.rename': ({ name }) => name,
      'machines.setAddress': ({ address }) => address,
      'machines.remove': () => {},
      'machines.update': () => {},
      'clones.start': () => ({ id: 'clone-1' }),
      'clones.retry': () => {},
      'clones.dismiss': () => {},
      'projects.cloneSource': () => ({ url: 'https://github.com/acme/app' }),
      'projects.ignoredFiles': () => ({ entries: [] }),
      'projects.readIgnoredFile': () => ({ data: new Uint8Array(), size: 0 }),
      'projects.cloneFolder': ({ path }) => ({ path: path ?? '/home/dev/loom/projects/app', inUse: false }),
      'projects.clone': () => {},
      'projects.writeClonedFile': () => ({ written: true }),
      'projects.finishClone': () => {},
      'projects.cancelClone': () => {},
      ...handlers,
    };
  }

  value<T extends TopicName>(topic: T, ...params: TopicArgs<T>): Topics[T] {
    const k = key(topic, params);
    const value = (this.values.has(k) ? this.values.get(k) : EMPTY[topic]) as Topics[T];
    if (topic !== 'panels') return value;
    const running = new Set(this.value('terminals', ...(params as TopicArgs<'terminals'>)).map((t) => t.id));
    const [{ sessionId }] = params as TopicArgs<'panels'>;
    const session = this.value('sessions').find((s) => s.id === sessionId);
    const hasGit = !session || usesGit(session, this.value('projects').find((p) => p.id === session.projectId));
    const { layout, browser } = this.value('settings');
    return servedPanels(value as SessionPanels, { layout, ended: (id) => !running.has(id), usesGit: hasGit, browserOn: browser }) as Topics[T];
  }

  calls<C extends CommandName>(command: C): Commands[C]['params'][] {
    return this.invoked.filter((i) => i.command === command).map((i) => i.params as Commands[C]['params']);
  }

  private settingsCommands(): Pick<Handlers, keyof typeof SETTINGS_COMMANDS> {
    const context: SettingsContext = { checkAgent: () => {} };
    return Object.fromEntries(Object.entries(SETTINGS_COMMANDS).map(([command, change]) => [command, (params: never) => this.changeSettings(change(params, this.value('settings'), context))])) as Pick<Handlers, keyof typeof SETTINGS_COMMANDS>;
  }

  private changeSettings(change: Partial<Settings>): Settings {
    const settings = { ...this.value('settings'), ...change };
    this.publish('settings', settings);
    return settings;
  }

  publish<T extends TopicName>(topic: T, value: Topics[T], ...params: TopicArgs<T>): void {
    const k = key(topic, params);
    this.values.set(k, value);
    this.notify(k, this.value(topic, ...params));
    if (topic === 'settings') {
      for (const listened of this.listeners.keys()) {
        const [name, panelParams] = JSON.parse(listened) as [TopicName, TopicArgs<'panels'>[0]];
        if (name === 'panels') this.notify(listened, this.value('panels', panelParams));
      }
    }
    if (topic === 'terminals') this.notify(key('panels', params), this.value('panels', ...(params as TopicArgs<'panels'>)));
  }

  private notify(k: string, value: unknown): void {
    for (const listener of this.listeners.get(k) ?? []) (listener as (value: unknown) => void)(value);
  }

  invoke: LoomApi['invoke'] = async (command, ...params) => {
    this.invoked.push({ command, params: params[0] });
    return this.handlers[command](params[0] as never) as never;
  };

  subscribe: LoomApi['subscribe'] = (topic, listener, ...params) => {
    const k = key(topic, params);
    let set = this.listeners.get(k);
    if (!set) this.listeners.set(k, (set = new Set()));
    const typed = set as unknown as Set<typeof listener>;
    typed.add(listener);
    listener(this.value(topic, ...params));
    return () => typed.delete(listener);
  };
}

function key(topic: TopicName, params: unknown[]): string {
  return JSON.stringify([topic, ...params]);
}
