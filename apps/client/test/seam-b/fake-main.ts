// Seam B: a fake main implementing the same typed API the real one does, so
// renderer tests control exactly what main reports.
import { ownLocale } from '../../src/shared/dates';
import { DEFAULT_KEYBINDINGS, remap } from '../../src/shared/shortcuts';
import { DEFAULT_SETTINGS, type CommandName, Commands, LoomApi, TopicArgs, TopicName, Topics, type UsageDashboard, type UsageRange } from '../../src/shared/api';
import { clampPanelSize, servedPanels, withPanelPlace, type SessionPanels } from '../../src/shared/panels';
import { clampInboxWidth } from '../../src/shared/window';

/** A dashboard with nothing recorded, over `days` days ending 5 November 2026. */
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

/**
 * A Session's Panels with the Side area shown on Changes, as a user who opened
 * it left them. The fake serves these for a Session it wasn't given any for, as
 * most tests start there; a new Session's are DEFAULT_SESSION_PANELS, hidden.
 */
export const SHOWN_PANELS: SessionPanels = { side: { panels: ['changes'], shown: 'changes', open: true }, dock: { panels: [], shown: null, open: false } };

/** A Session's Panels with both areas hidden: Changes open in the Side area, but not shown, as in a new Session. */
export const HIDDEN_PANELS: SessionPanels = { side: { panels: ['changes'], shown: 'changes', open: false }, dock: { panels: [], shown: null, open: false } };

type Handlers = { [C in CommandName]: (params: Commands[C]['params']) => Commands[C]['result'] | Promise<Commands[C]['result']> };

/** Topics that need no parameters, which the constructor can seed. */
type PlainTopics = Pick<Topics, 'environments' | 'projects' | 'removedProjects' | 'settings' | 'sessions' | 'database' | 'openSession' | 'update' | 'about' | 'usage' | 'subscriptionLimits' | 'leftoverWorktrees' | 'cleanupNotice'>;

const EMPTY: { [T in TopicName]: Topics[T] } = {
  environments: [],
  projects: [],
  removedProjects: [],
  settings: DEFAULT_SETTINGS,
  sessions: [],
  transcript: [],
  subagents: [],
  subagentTranscript: [],
  panels: SHOWN_PANELS,
  highlights: { highlights: [], seenThrough: 0, pending: false, checking: false },
  reviewThreads: [],
  terminals: [],
  terminalOutput: { data: new Uint8Array() },
  servers: [],
  database: { state: 'ok' },
  openSession: null,
  update: { state: 'none' },
  about: { version: '1.1.0', updated: false },
  usage: { counting: false, revision: 0 },
  subscriptionLimits: [],
  leftoverWorktrees: [],
  cleanupNotice: null,
};

export class FakeMain implements LoomApi {
  /** Each topic's value, by topic and parameters. */
  private values = new Map<string, unknown>();
  private listeners = new Map<string, Set<(value: never) => void>>();
  readonly invoked: Array<{ command: CommandName; params: unknown }> = [];
  /** The path on this machine of each file a test gives one, as the preload says; files with none have no path. */
  readonly paths = new Map<File, string>();
  pathOf = (file: File) => this.paths.get(file) ?? '';
  private handlers: Handlers;

  /** `handlers` replaces what the given commands do; the rest do nothing. */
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
      // Applies the edit, as main does once it has checked it.
      'projects.edit': ({ id, name, color, avatar, defaultAgent, defaultModel, defaultBranch }) => {
        const projects = this.value('projects').map((p) => {
          if (p.id !== id) return p;
          const { avatar: _avatar, defaultModel: _model, defaultBranch: _branch, ...rest } = p;
          const nextAvatar = avatar === undefined ? p.avatar : (avatar ?? undefined);
          const otherAgent = defaultAgent !== undefined && defaultAgent !== p.defaultAgent;
          const nextModel = defaultModel === undefined ? (otherAgent ? undefined : p.defaultModel) : (defaultModel ?? undefined);
          const nextBranch = defaultBranch === undefined ? p.defaultBranch : defaultBranch?.trim() || undefined;
          return {
            ...rest,
            ...(name !== undefined && { name: name.trim() }),
            ...(color && { color }),
            ...(defaultAgent !== undefined && { defaultAgent }),
            ...(nextAvatar && { avatar: nextAvatar }),
            ...(nextModel && { defaultModel: nextModel }),
            ...(nextBranch && { defaultBranch: nextBranch }),
          };
        });
        this.publish('projects', projects);
        return projects.find((p) => p.id === id)!;
      },
      'projects.issues': () => [],
      'projects.branches': () => ({ defaultBase: { name: 'main', remote: true }, bases: [{ name: 'main', remote: true }], existing: [], worktrees: [] }),
      'projects.check': () => {},
      'projects.models': () => [],
      'projects.primaryAgents': () => [],
      'projects.commands': () => [],
      'projects.subagentTypes': () => [],
      'sessions.subagentTypes': () => [],
      'projects.files': () => [],
      'sessions.files': () => [],
      'sessions.page': () => '',
      'sessions.pageSource': () => '',
      'sessions.attachment': () => {
        throw new Error('sessions.attachment is not scripted');
      },
      'sessions.check': () => {},
      'sessions.linkIssue': () => {},
      'sessions.unlinkIssue': () => {},
      'sessions.issue': () => {
        throw new Error('sessions.issue is not scripted');
      },
      'settings.setModelPrice': ({ model, price }) => {
        const { [model]: _was, ...others } = this.value('settings').modelPrices;
        const settings = { ...this.value('settings'), modelPrices: price ? { ...others, [model]: price } : others };
        this.publish('settings', settings);
        return settings;
      },
      'settings.setWorktreeRoot': ({ worktreeRoot }) => {
        const settings = { ...this.value('settings'), worktreeRoot };
        this.publish('settings', settings);
        return settings;
      },
      'settings.setEditorCommand': ({ editorCommand }) => {
        const settings = { ...this.value('settings'), editorCommand };
        this.publish('settings', settings);
        return settings;
      },
      'settings.setTerminalCommand': ({ terminalCommand }) => {
        const settings = { ...this.value('settings'), terminalCommand };
        this.publish('settings', settings);
        return settings;
      },
      'settings.setStuckAfterMinutes': ({ minutes }) => {
        const settings = { ...this.value('settings'), stuckAfterMinutes: minutes };
        this.publish('settings', settings);
        return settings;
      },
      'settings.setAutoPromptDefault': ({ on }) => {
        const settings = { ...this.value('settings'), autoPromptDefault: on };
        this.publish('settings', settings);
        return settings;
      },
      'settings.setAutoArchive': (change) => {
        const settings = { ...this.value('settings'), autoArchive: { ...this.value('settings').autoArchive, ...change } };
        this.publish('settings', settings);
        return settings;
      },
      'settings.setLeads': ({ on }) => {
        const settings = { ...this.value('settings'), leads: on };
        this.publish('settings', settings);
        return settings;
      },
      'settings.setDeleteMergedBranches': ({ on }) => {
        const settings = { ...this.value('settings'), deleteMergedBranches: on };
        this.publish('settings', settings);
        return settings;
      },
      'settings.setApprovalModeDefault': ({ mode }) => {
        const settings = { ...this.value('settings'), approvalModeDefault: mode };
        this.publish('settings', settings);
        return settings;
      },
      'settings.setDefaultAgent': ({ agent }) => {
        const settings = { ...this.value('settings'), defaultAgent: agent };
        this.publish('settings', settings);
        return settings;
      },
      'settings.setAgentOn': ({ agent, on }) => {
        const others = this.value('settings').agentsOff.filter((name) => name !== agent);
        const settings = { ...this.value('settings'), agentsOff: on ? others : [...others, agent] };
        this.publish('settings', settings);
        return settings;
      },
      'settings.setAgentPath': ({ agent, environmentId, path }) => {
        const { agentPaths } = this.value('settings');
        const settings = { ...this.value('settings'), agentPaths: { ...agentPaths, [environmentId]: { ...agentPaths[environmentId], [agent]: path } } };
        this.publish('settings', settings);
        return settings;
      },
      'settings.setDiffCollapsedPatterns': ({ patterns }) => {
        const settings = { ...this.value('settings'), diffCollapsedPatterns: patterns };
        this.publish('settings', settings);
        return settings;
      },
      'settings.setAppearance': (appearance) => {
        const settings = { ...this.value('settings'), ...appearance };
        this.publish('settings', settings);
        return settings;
      },
      'settings.setDateFormat': (dates) => {
        const settings = { ...this.value('settings'), ...dates };
        this.publish('settings', settings);
        return settings;
      },
      // The runner's own regional format, as the renderer takes it before main says.
      'settings.systemLocale': ownLocale,
      'settings.setHighlights': (highlights) => {
        if ((highlights.on || highlights.model) && !highlights.agent) throw new Error('Pick the agent that checks Sessions for highlights before its model.');
        if (highlights.on && !highlights.model) throw new Error('Pick the model that checks Sessions for highlights before turning it on.');
        const settings = { ...this.value('settings'), highlights };
        this.publish('settings', settings);
        return settings;
      },
      'settings.setDiffView': (diffView) => {
        const settings = { ...this.value('settings'), diffView };
        this.publish('settings', settings);
        return settings;
      },
      'settings.setUsageChipLimit': ({ limit }) => {
        const settings = { ...this.value('settings'), usageChipLimit: limit };
        this.publish('settings', settings);
        return settings;
      },
      'settings.setPanelSize': ({ kind, dimension, size }) => {
        const current = this.value('settings');
        const { layout } = current;
        const settings = { ...current, layout: { ...layout, [dimension]: { ...layout[dimension], [kind]: clampPanelSize(kind, dimension, size) } } };
        this.publish('settings', settings);
        return settings;
      },
      'settings.setPanelPlace': ({ kind, area, stack = 'first' }) => {
        const current = this.value('settings');
        const settings = { ...current, layout: withPanelPlace(current.layout, kind, { area, stack }) };
        this.publish('settings', settings);
        return settings;
      },
      'settings.setInbox': ({ width, open }) => {
        const current = this.value('settings');
        const settings = { ...current, inbox: { width: width === undefined ? current.inbox.width : clampInboxWidth(width), open: open ?? current.inbox.open } };
        this.publish('settings', settings);
        return settings;
      },
      'settings.setApproval': ({ category, setting }) => {
        const current = this.value('settings');
        const settings = { ...current, approvals: { ...current.approvals, [category]: setting } };
        this.publish('settings', settings);
        return settings;
      },
      'settings.setNotification': ({ kind, on }) => {
        const current = this.value('settings');
        const settings = { ...current, notifications: { ...current.notifications, [kind]: on } };
        this.publish('settings', settings);
        return settings;
      },
      'settings.setKeybinding': ({ name, shortcut }) => {
        const current = this.value('settings');
        const settings = { ...current, keybindings: remap(current.keybindings, name, shortcut) };
        this.publish('settings', settings);
        return settings;
      },
      'settings.setSingleKeyShortcuts': ({ on }) => {
        const current = this.value('settings');
        const settings = { ...current, keybindings: { ...current.keybindings, singleKeys: on } };
        this.publish('settings', settings);
        return settings;
      },
      'settings.resetKeybindings': () => {
        const settings = { ...this.value('settings'), keybindings: DEFAULT_KEYBINDINGS };
        this.publish('settings', settings);
        return settings;
      },
      'window.showing': () => {},
      'sessions.list': () => this.value('sessions'),
      'sessions.create': () => {
        throw new Error('sessions.create is not scripted');
      },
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
      'sessions.setBabysitting': () => {},
      'sessions.setUnread': () => true,
      'sessions.snooze': () => {},
      'sessions.rename': () => {},
      'sessions.searchConversations': () => [],
      'sessions.setPanels': ({ id, panels }) => this.publish('panels', panels, { sessionId: id }),
      'sessions.resolveHighlight': () => {},
      'sessions.seeHighlights': () => {},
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
      'sessions.answer': () => {},
      'sessions.trust': () => {},
      'sessions.approve': () => {},
      'usage.dashboard': ({ days }) => emptyDashboard(days),
      'usage.read': () => {},
      'usage.models': () => [],
      'database.restoreLatestSnapshot': () => {},
      'update.status': () => this.value('update'),
      'update.restart': () => {},
      'about.dismissUpdated': () => this.publish('about', { ...this.value('about'), updated: false }),
      'feedback.send': () => {},
      'worktrees.findLeftovers': () => this.value('leftoverWorktrees'),
      'worktrees.removeLeftover': () => ({ removed: true }),
      ...handlers,
    };
  }

  /**
   * The topic's current value. A Session's Panels are served as main serves
   * them: each where the Layout has its kind, without the Terminals the
   * Session's list doesn't have.
   */
  value<T extends TopicName>(topic: T, ...params: TopicArgs<T>): Topics[T] {
    const k = key(topic, params);
    const value = (this.values.has(k) ? this.values.get(k) : EMPTY[topic]) as Topics[T];
    if (topic !== 'panels') return value;
    const running = new Set(this.value('terminals', ...(params as TopicArgs<'terminals'>)).map((t) => t.id));
    return servedPanels(value as SessionPanels, this.value('settings').layout, (id) => !running.has(id)) as Topics[T];
  }

  /** Publishes a new value on `topic`, as main does when its state changes; the Panels it changes with it too. */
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
