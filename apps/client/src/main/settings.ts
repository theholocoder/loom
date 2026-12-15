// Loom's own settings, kept as JSON values in the database's settings table.
import { UserError } from '../shared/errors';
import { DEFAULT_APPROVALS, DEFAULT_AUTO_ARCHIVE, type AutoArchiveSettings, DEFAULT_NOTIFICATIONS, DEFAULT_SETTINGS, isApprovalCategory, isApprovalMode, isUsageChipLimit, isUsageRange, isNotificationKind, MODEL_PRICE_KINDS, modelKey, type ApprovalCategory, type ModelPrice, type ApprovalMode, type ApprovalSetting, type DiffViewSettings, type HighlightsSettings, type NotificationKind, type Settings as SettingsValues, type UsageChipLimit, type UsageRange } from '../shared/api';
import { clampPanelSize, isPanelArea, isPanelDimension, isPanelKind, isPanelStack, readLayout, withPanelPlace, type LayoutSettings, type PanelArea, type PanelDimension, type PanelKind, type PanelStack } from '../shared/panels';
import { DEFAULT_KEYBINDINGS, readKeybindings, remap, type Shortcut, type ShortcutName } from '../shared/shortcuts';
import { clampInboxWidth, readInbox, type InboxSettings } from '../shared/window';
import { checkTrueOrFalse } from '../shared/checks';
import { splitCommandLine } from './command-line';
import { checkLeadInstructions } from './sessions/lead-instructions';
import { isDateFormat, isHourCycle, type DateSettings } from '../shared/dates';
import { isAccent, isDarkTheme, isDensity, isFontSize, isLightTheme, isMonoFont, isThemeChoice, isUiFont, type Appearance } from '../shared/appearance';
import type { Agents } from './agents/registry';
import type { LoomDatabase } from './storage/database';

export interface SettingsOptions {
  /** Rejects, saying why, a worktree root no worktree could go under. */
  checkWorktreeRootFolder?: (root: string) => Promise<void>;
  agents: Pick<Agents, 'find' | 'get'>;
}

export class Settings {
  private adopting: Promise<void> | undefined;

  private constructor(
    private readonly db: LoomDatabase,
    private current: SettingsValues,
    private readonly onChange: (settings: SettingsValues) => void,
    private readonly options: SettingsOptions,
  ) {}

  /** The settings in the database, defaults for those never set. */
  static async load(db: LoomDatabase, onChange: (settings: SettingsValues) => void, options: SettingsOptions): Promise<Settings> {
    const rows = await db.selectFrom('settings').selectAll().execute();
    const stored = Object.fromEntries(rows.map((row) => [row.key, JSON.parse(row.value) as unknown]));
    const current = { ...DEFAULT_SETTINGS };
    if (typeof stored.worktreeRoot === 'string') current.worktreeRoot = stored.worktreeRoot;
    if (typeof stored.editorCommand === 'string') current.editorCommand = stored.editorCommand;
    if (typeof stored.terminalCommand === 'string') current.terminalCommand = stored.terminalCommand;
    if (Array.isArray(stored.diffCollapsedPatterns) && stored.diffCollapsedPatterns.every((p) => typeof p === 'string')) {
      current.diffCollapsedPatterns = stored.diffCollapsedPatterns as string[];
    }
    if (isWholeAtLeastOne(stored.stuckAfterMinutes)) current.stuckAfterMinutes = stored.stuckAfterMinutes;
    if (typeof stored.autoPromptDefault === 'boolean') current.autoPromptDefault = stored.autoPromptDefault;
    current.autoArchive = readAutoArchive(stored.autoArchive);
    if (typeof stored.deleteMergedBranches === 'boolean') current.deleteMergedBranches = stored.deleteMergedBranches;
    if (typeof stored.leads === 'boolean') current.leads = stored.leads;
    if (typeof stored.leadInstructions === 'string') current.leadInstructions = stored.leadInstructions;
    if (isWholeAtLeastOne(stored.leadRunningLimit)) current.leadRunningLimit = stored.leadRunningLimit;
    if (isApprovalMode(stored.approvalModeDefault)) current.approvalModeDefault = stored.approvalModeDefault;
    if (isUsageChipLimit(stored.usageChipLimit)) current.usageChipLimit = stored.usageChipLimit;
    if (isUsageRange(stored.dashboardRange)) current.dashboardRange = stored.dashboardRange;
    if (typeof stored.defaultAgent === 'string' && options.agents.find(stored.defaultAgent)) current.defaultAgent = stored.defaultAgent;
    if (Array.isArray(stored.agentsOff)) current.agentsOff = stored.agentsOff.filter((name): name is string => typeof name === 'string' && !!options.agents.find(name));
    current.agentPaths = readAgentPaths(stored.agentPaths);
    // Categories stored are kept; one Loom no longer has is dropped, and a new one gets its default.
    if (typeof stored.approvals === 'object' && stored.approvals !== null) {
      const approvals = { ...DEFAULT_APPROVALS };
      for (const [category, setting] of Object.entries(stored.approvals)) if (isApprovalCategory(category) && isApprovalSetting(setting)) approvals[category] = setting;
      current.approvals = approvals;
    }
    // Each kind stands alone: one Loom no longer has is dropped, a new one is off.
    if (typeof stored.notifications === 'object' && stored.notifications !== null) {
      const notifications = { ...DEFAULT_NOTIFICATIONS };
      for (const [kind, on] of Object.entries(stored.notifications)) if (isNotificationKind(kind) && typeof on === 'boolean') notifications[kind] = on;
      current.notifications = notifications;
    }
    // Each Panel kind's area and size stand alone: one Loom no longer has is dropped, one never set takes its kind's own.
    current.layout = readLayout(stored.layout);
    current.inbox = readInbox(stored.inbox);
    // Each remapped shortcut stands alone: one Loom no longer takes goes back to its own.
    current.keybindings = readKeybindings(stored.keybindings);
    // Each part of the Changes view's layout stands alone: one Loom no longer takes falls back to its default.
    if (typeof stored.diffView === 'object' && stored.diffView !== null) {
      const { fileList, wrap, sideBySide } = stored.diffView as Record<string, unknown>;
      current.diffView = {
        fileList: typeof fileList === 'boolean' ? fileList : current.diffView.fileList,
        wrap: typeof wrap === 'boolean' ? wrap : current.diffView.wrap,
        sideBySide: typeof sideBySide === 'boolean' ? sideBySide : current.diffView.sideBySide,
      };
    }
    // Kept only as it can be set: an agent and its model while on.
    try {
      current.highlights = checkHighlights(stored.highlights as HighlightsSettings, options.agents);
    } catch {
      // Never set, or not as Loom takes it: off.
    }
    if (typeof stored.modelPrices === 'object' && stored.modelPrices !== null) {
      current.modelPrices = Object.fromEntries(Object.entries(stored.modelPrices).filter(([, price]) => isModelPrice(price)));
    }
    // A value Loom no longer offers falls back to the default.
    for (const [key, { valid }] of [...APPEARANCE_FIELDS, ...DATE_FIELDS]) if (valid(stored[key])) Object.assign(current, { [key]: stored[key] });
    return new Settings(db, current, onChange, options);
  }

  get value(): SettingsValues {
    return this.current;
  }

  async setWorktreeRoot(worktreeRoot: string): Promise<SettingsValues> {
    const root = checkWorktreeRoot(worktreeRoot);
    await this.options.checkWorktreeRootFolder?.(root);
    return this.set('worktreeRoot', root);
  }

  async setEditorCommand(editorCommand: string): Promise<SettingsValues> {
    const command = checkCommand(editorCommand);
    if (!command) throw new UserError('The editor command is empty: Loom needs it to open the editor.');
    return this.set('editorCommand', command);
  }

  async setTerminalCommand(terminalCommand: string): Promise<SettingsValues> {
    return this.set('terminalCommand', checkCommand(terminalCommand));
  }

  async setDiffCollapsedPatterns(patterns: string[]): Promise<SettingsValues> {
    if (!Array.isArray(patterns) || !patterns.every((p) => typeof p === 'string')) throw new Error('The collapsed-file patterns must be a list of text.');
    return this.set('diffCollapsedPatterns', patterns.map((p) => p.trim()).filter(Boolean));
  }

  async setStuckAfterMinutes(minutes: number): Promise<SettingsValues> {
    if (!isWholeAtLeastOne(minutes)) throw new UserError('A Session is stuck after a whole number of minutes, at least 1.');
    return this.set('stuckAfterMinutes', minutes);
  }

  async setAutoPromptDefault(on: boolean): Promise<SettingsValues> {
    checkTrueOrFalse(on, 'Whether auto-prompt is on');
    return this.set('autoPromptDefault', on);
  }

  async setAutoArchive(change: Partial<AutoArchiveSettings>): Promise<SettingsValues> {
    const { on = this.current.autoArchive.on, days = this.current.autoArchive.days } = change;
    checkTrueOrFalse(on, 'Whether Sessions left Waiting are auto-archived');
    if (!isWholeAtLeastOne(days)) throw new UserError('Auto-archive waits a whole number of days, at least 1.');
    return this.set('autoArchive', { on, days });
  }

  async setDeleteMergedBranches(on: boolean): Promise<SettingsValues> {
    checkTrueOrFalse(on, 'Whether merged branches are deleted');
    return this.set('deleteMergedBranches', on);
  }

  async setLeads(on: boolean): Promise<SettingsValues> {
    checkTrueOrFalse(on, 'Whether Leads are on');
    return this.set('leads', on);
  }

  async setLeadInstructions(instructions: string): Promise<SettingsValues> {
    return this.set('leadInstructions', checkLeadInstructions(instructions));
  }

  async setLeadRunningLimit(limit: number): Promise<SettingsValues> {
    if (!isWholeAtLeastOne(limit)) throw new UserError('A Lead runs a whole number of Sessions at once, at least 1.');
    return this.set('leadRunningLimit', limit);
  }

  async setApprovalModeDefault(mode: ApprovalMode): Promise<SettingsValues> {
    if (!isApprovalMode(mode)) throw new Error(`"${String(mode)}" is not an Approval mode`);
    return this.set('approvalModeDefault', mode);
  }

  async setDefaultAgent(agent: string): Promise<SettingsValues> {
    this.options.agents.get(agent);
    return this.set('defaultAgent', agent);
  }

  async setAgentOn(agent: string, on: boolean): Promise<SettingsValues> {
    this.options.agents.get(agent);
    checkTrueOrFalse(on, 'Whether an agent is on');
    const others = this.current.agentsOff.filter((name) => name !== agent);
    return this.set('agentsOff', on ? others : [...others, agent]);
  }

  async setAgentPath(agent: string, environmentId: string, path: string): Promise<SettingsValues> {
    this.options.agents.get(agent);
    if (typeof path !== 'string') throw new Error('The binary path must be text.');
    const { [agent]: _previous, ...others } = this.current.agentPaths[environmentId] ?? {};
    const trimmed = path.trim();
    const paths = trimmed ? { ...others, [agent]: checkRootedPath(trimmed, `the path of ${agent}`) } : others;
    return this.set('agentPaths', { ...this.current.agentPaths, [environmentId]: paths });
  }

  adoptDefaultAgent(agent: string): Promise<void> | undefined {
    if (this.current.defaultAgent !== undefined || this.adopting) return this.adopting;
    this.adopting = this.setDefaultAgent(agent)
      .then(
        () => {},
        (error: unknown) => console.error('could not keep the default agent:', error),
      )
      .finally(() => (this.adopting = undefined));
    return this.adopting;
  }

  /** Sets whether the agent asks before actions of `category`; rejects an unknown category or setting. */
  async setApproval(category: ApprovalCategory, setting: ApprovalSetting): Promise<SettingsValues> {
    if (!isApprovalCategory(category)) throw new Error(`"${String(category)}" is not an approval category`);
    if (!isApprovalSetting(setting)) throw new Error(`An approval setting is "allow" or "ask", not "${String(setting)}"`);
    return this.set('approvals', { ...this.current.approvals, [category]: setting });
  }

  /** Turns desktop notifications of one kind of news on or off; rejects an unknown kind. */
  async setNotification(kind: NotificationKind, on: boolean): Promise<SettingsValues> {
    if (!isNotificationKind(kind)) throw new Error(`"${String(kind)}" is not a kind of notification`);
    checkTrueOrFalse(on, 'Whether a notification is on');
    return this.set('notifications', { ...this.current.notifications, [kind]: on });
  }

  /** Sets an action's shortcut, taking it from any other that had it; rejects one Loom can't run. */
  async setKeybinding(name: ShortcutName, shortcut: Shortcut | null | 'default'): Promise<SettingsValues> {
    return this.set('keybindings', remap(this.current.keybindings, name, shortcut));
  }

  /** Turns the shortcuts without Ctrl on or off. */
  async setSingleKeyShortcuts(on: boolean): Promise<SettingsValues> {
    checkTrueOrFalse(on, 'Whether the single-key shortcuts run');
    return this.set('keybindings', { ...this.current.keybindings, singleKeys: on });
  }

  /** Puts every shortcut back to Loom's own. */
  async resetKeybindings(): Promise<SettingsValues> {
    return this.set('keybindings', DEFAULT_KEYBINDINGS);
  }

  /** Sets the parts of the look given; rejects them all if any is not one Loom offers. */
  async setAppearance(appearance: Partial<Appearance>): Promise<SettingsValues> {
    if (typeof appearance !== 'object' || appearance === null) throw new Error('The look must be an object.');
    return this.setFields(APPEARANCE_FIELDS, appearance);
  }

  /** Sets the regional format dates and times follow, or their clock; rejects both if either is not one Loom offers. */
  async setDateFormat(dates: Partial<DateSettings>): Promise<SettingsValues> {
    if (typeof dates !== 'object' || dates === null) throw new Error('How dates are written must be an object.');
    return this.setFields(DATE_FIELDS, dates);
  }

  /** Sets the fields of `values` given, once each is checked against `fields`; sets none if one is wrong. */
  private async setFields<K extends string>(fields: [K, CheckedField][], values: Partial<Record<K, unknown>>): Promise<SettingsValues> {
    const given = fields.filter(([key]) => values[key] !== undefined);
    for (const [key, { valid, what }] of given) if (!valid(values[key])) throw new Error(`"${String(values[key])}" is not ${what}`);
    return this.setAll(Object.fromEntries(given.map(([key]) => [key, values[key]])));
  }

  async setModelPrice(model: string, price: ModelPrice | null): Promise<SettingsValues> {
    if (typeof model !== 'string' || model.trim() === '') throw new Error('A Model price needs the model it prices.');
    if (price !== null && !isModelPrice(price)) throw new Error('A Model price is a number of dollars, zero or more, per million tokens of each kind.');
    const key = modelKey(model.trim());
    const others = Object.fromEntries(Object.entries(this.current.modelPrices).filter(([priced]) => priced !== key));
    return this.set('modelPrices', price === null ? others : { ...others, [key]: pick(price) });
  }

  /** Sets a Panel kind's width or height in the Layout, kept within its minimum and maximum. */
  async setPanelSize(kind: PanelKind, dimension: PanelDimension, size: number): Promise<SettingsValues> {
    if (!isPanelKind(kind)) throw new Error(`"${String(kind)}" is not a Panel.`);
    if (!isPanelDimension(dimension)) throw new Error(`A Panel's size is its width or its height, not "${String(dimension)}".`);
    if (typeof size !== 'number' || !Number.isFinite(size)) throw new Error("A Panel's size must be a number of pixels.");
    return this.changeLayout((layout) => ({ ...layout, [dimension]: { ...layout[dimension], [kind]: clampPanelSize(kind, dimension, size) } }));
  }

  /** Sets the area a Panel kind sits in, in the Layout, the Side area or the Dock, and the stack of it: its first, unless told its second. */
  async setPanelPlace(kind: PanelKind, area: PanelArea, stack: PanelStack = 'first'): Promise<SettingsValues> {
    if (!isPanelKind(kind)) throw new Error(`"${String(kind)}" is not a Panel.`);
    if (!isPanelArea(area)) throw new Error(`A Panel sits in the Side area or the Dock, not "${String(area)}".`);
    if (!isPanelStack(stack)) throw new Error(`A Panel sits in its area's first or second stack, not "${String(stack)}".`);
    return this.changeLayout((layout) => withPanelPlace(layout, kind, { area, stack }));
  }

  /** The Layout changes asked for, one after another. */
  private layoutChanges: Promise<unknown> = Promise.resolve();

  /** Resolves once the Layout changes asked for so far are kept, or refused. */
  layoutKept(): Promise<void> {
    return this.layoutChanges.then(() => {});
  }

  /** Changes the Layout once those asked for before are kept, from the Layout they left, so that two asked for at once both stay. */
  private changeLayout(change: (layout: LayoutSettings) => LayoutSettings): Promise<SettingsValues> {
    const changing = this.layoutChanges.then(() => this.set('layout', change(this.current.layout)));
    this.layoutChanges = changing.catch(() => {});
    return changing;
  }

  /** Sets the Inbox's width, kept within its least and most, whether it is shown, or both. */
  async setInbox(inbox: Partial<InboxSettings>): Promise<SettingsValues> {
    if (typeof inbox !== 'object' || inbox === null) throw new Error("The Inbox's settings must be an object.");
    const { width, open } = inbox;
    if (width !== undefined && (typeof width !== 'number' || !Number.isFinite(width))) throw new Error("The Inbox's width must be a number of pixels.");
    if (open !== undefined) checkTrueOrFalse(open, 'Whether the Inbox is shown');
    const current = this.current.inbox;
    return this.set('inbox', { width: width === undefined ? current.width : clampInboxWidth(width), open: open ?? current.open });
  }

  async setUsageChipLimit(limit: UsageChipLimit): Promise<SettingsValues> {
    if (!isUsageChipLimit(limit)) throw new Error(`"${String(limit)}" is not a subscription limit the usage chip can show`);
    return this.set('usageChipLimit', limit);
  }

  async setDashboardRange(days: UsageRange): Promise<SettingsValues> {
    if (!isUsageRange(days)) throw new Error(`"${String(days)}" is not a range the Dashboard offers`);
    return this.set('dashboardRange', days);
  }

  /** Sets the Changes view's layout, all of it, so that quick changes can't undo each other. */
  async setDiffView(diffView: DiffViewSettings): Promise<SettingsValues> {
    const { fileList, wrap, sideBySide } = diffView;
    for (const part of [fileList, wrap, sideBySide]) checkTrueOrFalse(part, "Each part of the Changes view's layout");
    return this.set('diffView', { fileList, wrap, sideBySide });
  }

  /** Sets Session highlights, all of it; rejects a model without its agent, and turning it on without both. */
  async setHighlights(highlights: HighlightsSettings): Promise<SettingsValues> {
    return this.set('highlights', checkHighlights(highlights, this.options.agents));
  }

  private async set<K extends keyof SettingsValues>(key: K, value: SettingsValues[K]): Promise<SettingsValues> {
    return this.setAll({ [key]: value });
  }

  /** Keeps every setting given, then tells of the change once, so no one sees only some of them. */
  private async setAll(values: Partial<SettingsValues>): Promise<SettingsValues> {
    const rows = Object.entries(values).map(([key, value]) => ({ key, value: JSON.stringify(value) }));
    if (rows.length === 0) return this.current;
    await this.db
      .insertInto('settings')
      .values(rows)
      .onConflict((c) => c.column('key').doUpdateSet((eb) => ({ value: eb.ref('excluded.value') })))
      .execute();
    this.current = { ...this.current, ...values };
    this.onChange(this.current);
    return this.current;
  }
}

/** A setting picked from Loom's list: whether a value is one Loom offers, and what it should have been when it isn't. */
interface CheckedField {
  valid: (value: unknown) => boolean;
  what: string;
}

/** Each part of the look, and how to check it. */
const APPEARANCE_FIELDS = Object.entries({
  theme: { valid: isThemeChoice, what: 'a theme' },
  lightTheme: { valid: isLightTheme, what: 'a light theme' },
  darkTheme: { valid: isDarkTheme, what: 'a dark theme' },
  uiFont: { valid: isUiFont, what: 'a UI font Loom offers' },
  monoFont: { valid: isMonoFont, what: 'a monospace font Loom offers' },
  fontSize: { valid: isFontSize, what: 'a font size' },
  density: { valid: isDensity, what: 'a density' },
  accent: { valid: isAccent, what: 'an accent colour' },
} satisfies Record<keyof Appearance, CheckedField>) as [keyof Appearance, CheckedField][];

/** How dates and times are written, and how to check it. */
const DATE_FIELDS = Object.entries({
  dateFormat: { valid: isDateFormat, what: 'a regional format Loom offers' },
  hourCycle: { valid: isHourCycle, what: 'a clock: 12-hour, 24-hour or the format’s own' },
} satisfies Record<keyof DateSettings, CheckedField>) as [keyof DateSettings, CheckedField][];

function readAutoArchive(stored: unknown): AutoArchiveSettings {
  const { on, days } = typeof stored === 'object' && stored !== null ? (stored as Record<string, unknown>) : {};
  return { on: typeof on === 'boolean' ? on : DEFAULT_AUTO_ARCHIVE.on, days: isWholeAtLeastOne(days) ? days : DEFAULT_AUTO_ARCHIVE.days };
}

function isWholeAtLeastOne(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

/** Session highlights as Loom keeps them: the model and Effort trimmed, a blank one left out. */
function checkHighlights(highlights: HighlightsSettings, agents: Pick<Agents, 'get'>): HighlightsSettings {
  if (typeof highlights !== 'object' || highlights === null) throw new Error('Session highlights must be an object.');
  const { on, agent, model, effort } = highlights;
  checkTrueOrFalse(on, 'Whether Session highlights is on');
  if ((agent !== undefined && typeof agent !== 'string') || (model !== undefined && typeof model !== 'string') || (effort !== undefined && typeof effort !== 'string')) {
    throw new Error("Session highlights' agent, model and Effort must be text.");
  }
  const picked = model?.trim();
  const level = effort?.trim();
  if ((on || picked) && !agent) throw new UserError('Pick the agent that checks Sessions for highlights before its model.');
  if (agent) agents.get(agent);
  if (on && !picked) throw new UserError('Pick the model that checks Sessions for highlights before turning it on.');
  return { on, ...(agent ? { agent } : {}), ...(picked ? { model: picked } : {}), ...(picked && level ? { effort: level } : {}) };
}

/** Whether `value` is Allow or Ask. */
function isApprovalSetting(value: unknown): value is ApprovalSetting {
  return value === 'allow' || value === 'ask';
}

/** An editor or terminal command, trimmed; rejects one that can't be split into words. */
function checkCommand(command: string): string {
  splitCommandLine(command);
  return command.trim();
}

/** Rejects unless a worktree root is absolute or starts with `~`. */
export function checkWorktreeRoot(root: string): string {
  return checkRootedPath(root, 'the worktree root');
}

function checkRootedPath(path: string, what: string): string {
  const trimmed = path.trim();
  if (!isAbsolute(trimmed) && trimmed !== '~' && !/^~[/\\]/.test(trimmed)) {
    throw new UserError(`"${path}" can't be ${what}: it must be an absolute path or start with ~`);
  }
  return trimmed;
}

function readAgentPaths(stored: unknown): Record<string, Record<string, string>> {
  if (typeof stored !== 'object' || stored === null) return {};
  return Object.fromEntries(
    Object.entries(stored).flatMap(([environmentId, paths]) =>
      typeof paths === 'object' && paths !== null ? [[environmentId, Object.fromEntries(Object.entries(paths as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))]] : [],
    ),
  );
}

function isAbsolute(path: string): boolean {
  return path.startsWith('/') || /^[A-Za-z]:[/\\]/.test(path);
}

function isModelPrice(value: unknown): value is ModelPrice {
  return typeof value === 'object' && value !== null && MODEL_PRICE_KINDS.every((kind) => {
    const rate = (value as Record<string, unknown>)[kind];
    return typeof rate === 'number' && Number.isFinite(rate) && rate >= 0;
  });
}

function pick(price: ModelPrice): ModelPrice {
  return { input: price.input, output: price.output, cacheRead: price.cacheRead, cacheWrite: price.cacheWrite };
}
