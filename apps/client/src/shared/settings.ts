import { CHECKS_FILTERS, DEFAULT_MY_ISSUES_VIEW, DEFAULT_MY_MERGE_REQUESTS_VIEW, FORGE_LIST_SORTS, MERGE_REQUEST_ROLE_FILTERS, DEFAULT_APPROVALS, DEFAULT_AUTO_ARCHIVE, DEFAULT_DIFF_COLLAPSED_PATTERNS, DEFAULT_DIFF_VIEW, DEFAULT_NOTIFICATIONS, DEFAULT_SMART_NAMES, isApprovalMode, isUsageChipLimit, isUsageRange, MODEL_PRICE_KINDS, modelKey, type ApprovalSetting, type Either, type CommandName, type Commands, type HelperModelSettings, type ModelPrice, type Settings } from './api';
import { DEFAULT_APPEARANCE, isAccent, isDarkTheme, isDensity, isFontSize, isLightTheme, isMonoFont, isThemeChoice, isUiFont } from './appearance';
import { isSite } from './browser';
import { checkTrueOrFalse } from './checks';
import { splitCommandLine } from './command-line';
import { DEFAULT_DATE_SETTINGS, isDateFormat, isHourCycle } from './dates';
import { UserError } from './errors';
import { isMachineNumber, type MachineNumber } from './machine-ids';
import { checkDelegationInstructions } from './nested-sessions';
import { clampPanelSize, DEFAULT_LAYOUT, isPanelArea, isPanelDimension, isPanelKind, isPanelStack, readLayout, withPanelPlace } from './panels';
import { DEFAULT_KEYBINDINGS, readKeybindings, remap } from './shortcuts';
import { clampInboxWidth, DEFAULT_INBOX } from './window';

export interface SettingsContext {
  checkAgent: (name: string) => void;
}

interface Setting<V> {
  default: V;
  read(stored: unknown, context: SettingsContext): V;
  change?(change: never, current: V, context: SettingsContext): V;
}

interface ChangeableSetting<V, C = V> extends Setting<V> {
  change(change: C, current: V, context: SettingsContext): V;
}

type Check<V> = (value: unknown, context: SettingsContext) => V;

const SETTINGS = {
  worktreeRoot: checked('~/loom/worktrees', (root) => checkWorktreeRoot(text(root, 'The worktree root'))),
  projectsRoot: checked('~/loom/projects', (root) => checkRootedPath(text(root, 'The projects folder'), 'the projects folder')),
  editorCommand: checked('code', (editorCommand) => {
    const command = checkCommand(text(editorCommand, 'The editor command'));
    if (!command) throw new UserError('The editor command is empty: Loom needs it to open the editor.');
    return command;
  }),
  terminalCommand: checked('', (terminalCommand) => checkCommand(text(terminalCommand, 'The terminal command'))),
  diffCollapsedPatterns: checked(DEFAULT_DIFF_COLLAPSED_PATTERNS, (patterns) => {
    if (!Array.isArray(patterns) || !patterns.every((p) => typeof p === 'string')) throw new Error('The collapsed-file patterns must be a list of text.');
    return patterns.map((p) => p.trim()).filter(Boolean);
  }),
  stuckAfterMinutes: checked(15, wholeAtLeastOne('A Session is stuck after a whole number of minutes, at least 1.')),
  autoPromptDefault: checked(false, trueOrFalse('Whether auto-prompt is on')),
  autoArchive: fields(DEFAULT_AUTO_ARCHIVE, { on: trueOrFalse('Whether Sessions left Waiting are auto-archived'), days: wholeAtLeastOne('Auto-archive waits a whole number of days, at least 1.') }, { what: "Auto-archive's settings", part: "part of auto-archive's settings" }),
  deleteMergedBranches: checked(false, trueOrFalse('Whether merged branches are deleted')),
  nestedSessions: checked(false, trueOrFalse('Whether Nested sessions are on')),
  browser: checked(false, trueOrFalse('Whether the browser is on')),
  browserSites: { default: [], read: (stored) => (Array.isArray(stored) ? stored.filter(isSite) : []) },
  delegationInstructions: checked('', checkDelegationInstructions),
  preReleases: checked(false, trueOrFalse('Whether Loom gets pre-releases')),
  approvalModeDefault: checked('supervised', oneOf(isApprovalMode, 'an Approval mode')),
  defaultAgent: checked<string | undefined>(undefined, checkAgent),
  agentsOff: {
    default: [],
    read: (stored, context) => (Array.isArray(stored) ? stored.filter((name): name is string => attempt(() => !!checkAgent(name, context), false)) : []),
  },
  agentPaths: {
    default: {},
    read: (stored) => (isObject(stored) ? Object.fromEntries(Object.entries(stored).flatMap(([environmentId, paths]) => (isObject(paths) ? [[environmentId, Object.fromEntries(Object.entries(paths).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))]] : []))) : {}),
  },
  approvals: fields(DEFAULT_APPROVALS, eachPart(DEFAULT_APPROVALS, checkApprovalSetting), { what: 'The approval settings', part: 'an approval category' }),
  notifications: fields(DEFAULT_NOTIFICATIONS, eachPart(DEFAULT_NOTIFICATIONS, trueOrFalse('Whether a notification is on')), { what: 'The notification settings', part: 'a kind of notification' }),
  layout: { default: DEFAULT_LAYOUT, read: readLayout },
  inbox: fields(DEFAULT_INBOX, { width: orNull(inboxWidth), open: orNull(trueOrFalse('Whether the Inbox is shown')) }, { what: "The Inbox's settings", part: "part of the Inbox's settings" }),
  groupByProject: checked(false, trueOrFalse('Whether lists are grouped by Project')),
  showEssentials: checked(true, trueOrFalse('Whether Essentials is shown')),
  lastSession: { default: undefined, read: (stored) => (Number.isSafeInteger(stored) ? (stored as number) : undefined) },
  lastMachines: {
    default: {},
    read: (stored) => (isObject(stored) ? Object.fromEntries(Object.entries(stored).filter((entry): entry is [string, MachineNumber] => isMachineNumber(entry[1]))) : {}),
    change: (change: Record<string, MachineNumber>, current) => {
      if (!isObject(change) || !Object.values(change).every(isMachineNumber)) throw new Error('The machines last used must be numbers of machines.');
      return { ...current, ...change };
    },
  } satisfies ChangeableSetting<Record<string, MachineNumber>>,
  keybindings: { default: DEFAULT_KEYBINDINGS, read: readKeybindings },
  diffView: whole(DEFAULT_DIFF_VIEW, eachPart(DEFAULT_DIFF_VIEW, trueOrFalse("Each part of the Changes view's layout"))),
  smartNames: checked(DEFAULT_SMART_NAMES, helperModel({ what: 'Smart names', does: 'names new Sessions' })),
  modelPrices: {
    default: {},
    read: (stored) => (isObject(stored) ? Object.fromEntries(Object.entries(stored).filter((entry): entry is [string, ModelPrice] => isModelPrice(entry[1]))) : {}),
    change: (change: Record<string, ModelPrice | null>, current) => {
      if (!isObject(change)) throw new Error('The Model prices to change must be an object.');
      return Object.entries(change).reduce((prices, [model, price]) => {
        if (model.trim() === '') throw new Error('A Model price needs the model it prices.');
        if (price !== null && !isModelPrice(price)) throw new Error('A Model price is a number of dollars, zero or more, per million tokens of each kind.');
        const key = modelKey(model.trim());
        const others = Object.fromEntries(Object.entries(prices).filter(([priced]) => priced !== key));
        return price === null ? others : { ...others, [key]: pickPrice(price) };
      }, current);
    },
  } satisfies ChangeableSetting<Record<string, ModelPrice>, Record<string, ModelPrice | null>>,
  usageChipLimit: checked('auto', oneOf(isUsageChipLimit, 'a subscription limit the usage chip can show')),
  dashboardRange: checked(7, oneOf(isUsageRange, 'a range the Dashboard offers')),
  myMergeRequests: fields(
    DEFAULT_MY_MERGE_REQUESTS_VIEW,
    {
      sort: oneOf(keyOf(FORGE_LIST_SORTS), 'a sort My merge requests offers'),
      role: oneOf(keyOf(MERGE_REQUEST_ROLE_FILTERS), 'a role in a merge request'),
      draft: oneOf(isEither, 'any, yes or no'),
      checks: listOf(keyOf(CHECKS_FILTERS), 'a state of checks'),
      approved: oneOf(isEither, 'any, yes or no'),
      conflicts: oneOf(isEither, 'any, yes or no'),
      linkedSession: oneOf(isEither, 'any, yes or no'),
      hiddenGroups: listOf(isText, 'a group of the list'),
      hiddenAccounts: listOf(isText, 'a Forge account'),
    },
    { what: "My merge requests' sort and filters", part: "part of My merge requests' sort and filters" },
  ),
  myIssues: fields(
    DEFAULT_MY_ISSUES_VIEW,
    {
      sort: oneOf(keyOf(FORGE_LIST_SORTS), 'a sort My issues offers'),
      linkedSession: oneOf(isEither, 'any, yes or no'),
      labels: listOf(isText, 'a label'),
      milestones: listOf(isText, 'a milestone'),
      hiddenGroups: listOf(isText, 'a group of the list'),
      hiddenAccounts: listOf(isText, 'a Forge account'),
    },
    { what: "My issues' sort and filters", part: "part of My issues' sort and filters" },
  ),
  theme: checked(DEFAULT_APPEARANCE.theme, oneOf(isThemeChoice, 'a theme')),
  lightTheme: checked(DEFAULT_APPEARANCE.lightTheme, oneOf(isLightTheme, 'a light theme')),
  darkTheme: checked(DEFAULT_APPEARANCE.darkTheme, oneOf(isDarkTheme, 'a dark theme')),
  uiFont: checked(DEFAULT_APPEARANCE.uiFont, oneOf(isUiFont, 'a UI font Loom offers')),
  monoFont: checked(DEFAULT_APPEARANCE.monoFont, oneOf(isMonoFont, 'a monospace font Loom offers')),
  fontSize: checked(DEFAULT_APPEARANCE.fontSize, oneOf(isFontSize, 'a font size')),
  density: checked(DEFAULT_APPEARANCE.density, oneOf(isDensity, 'a density')),
  accent: checked(DEFAULT_APPEARANCE.accent, oneOf(isAccent, 'an accent colour')),
  dateFormat: checked(DEFAULT_DATE_SETTINGS.dateFormat, oneOf(isDateFormat, 'a regional format Loom offers')),
  hourCycle: checked(DEFAULT_DATE_SETTINGS.hourCycle, oneOf(isHourCycle, 'a clock: 12-hour, 24-hour or the format’s own')),
} satisfies Required<{ [K in keyof Settings]: Setting<Settings[K]> }>;

export const DEFAULT_SETTINGS = Object.fromEntries(Object.entries(SETTINGS).flatMap(([key, setting]) => (setting.default === undefined ? [] : [[key, setting.default]]))) as unknown as Settings;

export type SettingsChange = {
  [K in keyof typeof SETTINGS as (typeof SETTINGS)[K] extends { change: unknown } ? K : never]?: (typeof SETTINGS)[K] extends { change: (change: infer C, ...rest: never[]) => unknown } ? C : never;
};

export function readSettings(stored: Record<string, unknown>, context: SettingsContext): Settings {
  const settings: Record<string, Setting<unknown>> = SETTINGS;
  return Object.fromEntries(
    Object.entries(settings).flatMap(([key, setting]) => {
      const value = setting.read(stored[key], context);
      return value === undefined ? [] : [[key, value]];
    }),
  ) as unknown as Settings;
}

type SettingsCommandName = Exclude<Extract<CommandName, `settings.${string}`>, 'settings.systemLocale'>;

type SettingsCommand<C extends CommandName> = (params: Commands[C]['params'], current: Settings, context: SettingsContext) => Partial<Settings>;

export const SETTINGS_COMMANDS: { [C in SettingsCommandName]: SettingsCommand<C> } = {
  'settings.set': (change, current, context) => {
    if (!isObject(change)) throw new Error('The settings to change must be an object.');
    const settings: Record<string, Setting<unknown>> = SETTINGS;
    const given = Object.entries(change).filter(([, value]) => value !== undefined);
    return Object.fromEntries(
      given.map(([key, value]) => {
        const setting = Object.hasOwn(settings, key) ? settings[key] : undefined;
        if (!setting?.change) throw new Error(`"${key}" is not a setting Loom changes this way`);
        return [key, setting.change(value as never, current[key as keyof Settings], context)];
      }),
    );
  },
  'settings.setAgentOn': ({ agent, on }, { agentsOff }, context) => {
    context.checkAgent(agent);
    checkTrueOrFalse(on, 'Whether an agent is on');
    const others = agentsOff.filter((name) => name !== agent);
    return { agentsOff: on ? others : [...others, agent] };
  },
  'settings.setAgentPath': ({ agent, environmentId, path }, { agentPaths }, context) => {
    context.checkAgent(agent);
    if (typeof path !== 'string') throw new Error('The binary path must be text.');
    const { [agent]: _previous, ...others } = agentPaths[environmentId] ?? {};
    const trimmed = path.trim();
    const paths = trimmed ? { ...others, [agent]: checkRootedPath(trimmed, `the path of ${agent}`) } : others;
    return { agentPaths: { ...agentPaths, [environmentId]: paths } };
  },
  'settings.setBrowserSite': ({ site, allowed }, { browserSites }) => {
    if (!isSite(site)) throw new Error(`"${String(site)}" is not a site.`);
    checkTrueOrFalse(allowed, 'Whether the agent may use a site');
    const others = browserSites.filter((other) => other !== site);
    return { browserSites: allowed ? [...others, site].sort() : others };
  },
  'settings.setKeybinding': ({ name, shortcut }, { keybindings }) => ({ keybindings: remap(keybindings, name, shortcut) }),
  'settings.setSingleKeyShortcuts': ({ on }, { keybindings }) => {
    checkTrueOrFalse(on, 'Whether the single-key shortcuts run');
    return { keybindings: { ...keybindings, singleKeys: on } };
  },
  'settings.resetKeybindings': () => ({ keybindings: DEFAULT_KEYBINDINGS }),
  'settings.setPanelSize': ({ kind, dimension, size }, { layout }) => {
    if (!isPanelKind(kind)) throw new Error(`"${String(kind)}" is not a Panel.`);
    if (!isPanelDimension(dimension)) throw new Error(`A Panel's size is its width or its height, not "${String(dimension)}".`);
    if (typeof size !== 'number' || !Number.isFinite(size)) throw new Error("A Panel's size must be a number of pixels.");
    return { layout: { ...layout, [dimension]: { ...layout[dimension], [kind]: clampPanelSize(kind, dimension, size) } } };
  },
  'settings.setPanelPlace': ({ kind, area, stack = 'first' }, { layout }) => {
    if (!isPanelKind(kind)) throw new Error(`"${String(kind)}" is not a Panel.`);
    if (!isPanelArea(area)) throw new Error(`A Panel sits in the Side area or the Dock, not "${String(area)}".`);
    if (!isPanelStack(stack)) throw new Error(`A Panel sits in its area's first or second stack, not "${String(stack)}".`);
    return { layout: withPanelPlace(layout, kind, { area, stack }) };
  },
};

export function checkWorktreeRoot(root: string): string {
  return checkRootedPath(root, 'the worktree root');
}

function checked<V>(defaultValue: V, check: Check<V>): ChangeableSetting<V> {
  return {
    default: defaultValue,
    read: (stored, context) => attempt(() => check(stored, context), defaultValue),
    change: (value, _current, context) => check(value, context),
  };
}

function whole<V extends object>(defaults: V, checks: Checks<V>): ChangeableSetting<V> {
  return {
    default: defaults,
    read: (stored, context) => readParts(stored, defaults, checks, context),
    change: (value, _current, context) => {
      const given: Record<string, unknown> = isObject(value) ? value : {};
      return Object.fromEntries(Object.keys(defaults).map((part) => [part, checks[part as keyof V](given[part], context)])) as V;
    },
  };
}

function fields<V extends object>(defaults: V, checks: Checks<V>, { what, part }: { what: string; part: string }): ChangeableSetting<V, Partial<V>> {
  return {
    default: defaults,
    read: (stored, context) => readParts(stored, defaults, checks, context),
    change: (change, current, context) => {
      if (!isObject(change)) throw new Error(`${what} must be an object.`);
      const given = Object.entries(change).filter(([, value]) => value !== undefined);
      const checked = given.map(([key, value]) => {
        if (!Object.hasOwn(defaults, key)) throw new Error(`"${key}" is not ${part}`);
        return [key, checks[key as keyof V](value, context)];
      });
      return { ...current, ...Object.fromEntries(checked) };
    },
  };
}

type Checks<V> = { [P in keyof V]: Check<V[P]> };

function readParts<V extends object>(stored: unknown, defaults: V, checks: Checks<V>, context: SettingsContext): V {
  const kept = isObject(stored) ? stored : {};
  return Object.fromEntries(Object.entries(defaults).map(([part, value]) => [part, attempt(() => checks[part as keyof V](kept[part], context), value)])) as V;
}

function eachPart<V extends object>(defaults: V, check: Check<V[keyof V]>): Checks<V> {
  return Object.fromEntries(Object.keys(defaults).map((part) => [part, check])) as Checks<V>;
}

function attempt<V>(read: () => V, fallback: V): V {
  try {
    return read();
  } catch {
    return fallback;
  }
}

function oneOf<V>(valid: (value: unknown) => value is V, what: string): Check<V> {
  return (value) => {
    if (!valid(value)) throw new Error(`"${String(value)}" is not ${what}`);
    return value;
  };
}

function keyOf<K extends string>(choices: Record<K, unknown>): (value: unknown) => value is K {
  return (value): value is K => typeof value === 'string' && Object.hasOwn(choices, value);
}

function isEither(value: unknown): value is Either {
  return value === 'any' || value === 'yes' || value === 'no';
}

function isText(value: unknown): value is string {
  return typeof value === 'string';
}

function listOf<V>(valid: (value: unknown) => value is V, what: string): Check<V[]> {
  return (value) => {
    if (!Array.isArray(value)) throw new Error(`Not a list of ${what}`);
    const wrong = value.find((item) => !valid(item));
    if (wrong !== undefined) throw new Error(`"${String(wrong)}" is not ${what}`);
    return [...new Set(value as V[])];
  };
}

function trueOrFalse(what: string): Check<boolean> {
  return (value) => {
    checkTrueOrFalse(value, what);
    return value;
  };
}

function orNull<V>(check: Check<V>): Check<V | null> {
  return (value, context) => (value === null ? null : check(value, context));
}

function wholeAtLeastOne(wrong: string): Check<number> {
  return (value) => {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) throw new UserError(wrong);
    return value;
  };
}

function text(value: unknown, what: string): string {
  if (typeof value !== 'string') throw new Error(`${what} must be text.`);
  return value;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function inboxWidth(width: unknown): number {
  if (typeof width !== 'number' || !Number.isFinite(width)) throw new Error("The Inbox's width must be a number of pixels.");
  return clampInboxWidth(width);
}

function checkAgent(agent: unknown, context: SettingsContext): string {
  const name = text(agent, 'An agent');
  context.checkAgent(name);
  return name;
}

function checkApprovalSetting(setting: unknown): ApprovalSetting {
  if (setting !== 'allow' && setting !== 'ask') throw new Error(`An approval setting is "allow" or "ask", not "${String(setting)}"`);
  return setting;
}

function helperModel({ what, does }: { what: string; does: string }) {
  return (value: unknown, context: SettingsContext): HelperModelSettings => {
    if (!isObject(value)) throw new Error(`${what} must be an object.`);
    const { on, agent, model, effort } = value;
    checkTrueOrFalse(on, `Whether ${what} is on`);
    if ((agent !== undefined && typeof agent !== 'string') || (model !== undefined && typeof model !== 'string') || (effort !== undefined && typeof effort !== 'string')) {
      throw new Error(`${what}' agent, model and Effort must be text.`);
    }
    const picked = model?.trim();
    const level = effort?.trim();
    if ((on || picked) && !agent) throw new UserError(`Pick the agent that ${does} first.`);
    if (agent) context.checkAgent(agent);
    return { on, ...(agent ? { agent } : {}), ...(picked ? { model: picked } : {}), ...(picked && level ? { effort: level } : {}) };
  };
}

function checkCommand(command: string): string {
  splitCommandLine(command);
  return command.trim();
}

export function checkRootedPath(path: string, what: string): string {
  const trimmed = path.trim();
  if (!isAbsolute(trimmed) && trimmed !== '~' && !/^~[/\\]/.test(trimmed)) {
    throw new UserError(`"${path}" can't be ${what}: it must be an absolute path or start with ~`);
  }
  return trimmed;
}

function isAbsolute(path: string): boolean {
  return path.startsWith('/') || /^[A-Za-z]:[/\\]/.test(path);
}

function isModelPrice(value: unknown): value is ModelPrice {
  return isObject(value) && MODEL_PRICE_KINDS.every((kind) => {
    const rate = value[kind];
    return typeof rate === 'number' && Number.isFinite(rate) && rate >= 0;
  });
}

function pickPrice(price: ModelPrice): ModelPrice {
  return { input: price.input, output: price.output, cacheRead: price.cacheRead, cacheWrite: price.cacheWrite };
}
