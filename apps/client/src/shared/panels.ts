import { checkTrueOrFalse } from './checks';

export const PANEL_AREAS = ['side', 'dock'] as const;
export type PanelArea = (typeof PANEL_AREAS)[number];

export const PANEL_STACKS = ['first', 'second'] as const;
export type PanelStack = (typeof PANEL_STACKS)[number];

export function isPanelStack(value: unknown): value is PanelStack {
  return typeof value === 'string' && (PANEL_STACKS as readonly string[]).includes(value);
}

export interface PanelPlace {
  area: PanelArea;
  stack: PanelStack;
}

export function samePlace(a: PanelPlace, b: PanelPlace): boolean {
  return a.area === b.area && a.stack === b.stack;
}

export const PANEL_KINDS = ['sessions', 'changes', 'merge-request', 'issue', 'skills', 'terminal', 'browser'] as const;
export type PanelKind = (typeof PANEL_KINDS)[number];

export const PANEL_DIMENSIONS = ['width', 'height'] as const;
export type PanelDimension = (typeof PANEL_DIMENSIONS)[number];

export function isPanelDimension(value: unknown): value is PanelDimension {
  return typeof value === 'string' && (PANEL_DIMENSIONS as readonly string[]).includes(value);
}

/** The size a Panel kind takes, in pixels, until the user drags it, and the least it can be dragged to. */
export interface PanelSizeBounds {
  min: number;
  preferred: number;
}

export interface PanelKindSpec {
  area: PanelArea;
  width: PanelSizeBounds;
  height: PanelSizeBounds;
  several: boolean;
}

export const PANEL_SPECS: Record<PanelKind, PanelKindSpec> = {
  sessions: { area: 'side', width: { min: 280, preferred: 380 }, height: { min: 120, preferred: 280 }, several: false },
  changes: { area: 'side', width: { min: 280, preferred: 640 }, height: { min: 120, preferred: 340 }, several: false },
  'merge-request': { area: 'side', width: { min: 320, preferred: 400 }, height: { min: 160, preferred: 320 }, several: false },
  issue: { area: 'side', width: { min: 300, preferred: 380 }, height: { min: 120, preferred: 260 }, several: false },
  skills: { area: 'side', width: { min: 260, preferred: 340 }, height: { min: 120, preferred: 260 }, several: false },
  browser: { area: 'side', width: { min: 320, preferred: 560 }, height: { min: 160, preferred: 340 }, several: false },
  terminal: { area: 'dock', width: { min: 320, preferred: 520 }, height: { min: 120, preferred: 280 }, several: true },
};

/** How large any Panel can be dragged, in pixels; a smaller window caps it lower still (see the renderer's PanelArea). */
export const PANEL_MAX_SIZE: Record<PanelDimension, number> = { width: 1200, height: 1200 };

export function dimensionOf(area: PanelArea): PanelDimension {
  return area === 'side' ? 'width' : 'height';
}

export function splitDimensionOf(area: PanelArea): PanelDimension {
  return area === 'side' ? 'height' : 'width';
}

export function clampPanelSize(kind: PanelKind, dimension: PanelDimension, size: number): number {
  return Math.min(PANEL_MAX_SIZE[dimension], Math.max(PANEL_SPECS[kind][dimension].min, Math.round(size)));
}

export function otherArea(area: PanelArea): PanelArea {
  return area === 'side' ? 'dock' : 'side';
}

export function isPanelArea(value: unknown): value is PanelArea {
  return typeof value === 'string' && (PANEL_AREAS as readonly string[]).includes(value);
}

export function isPanelKind(value: unknown): value is PanelKind {
  return typeof value === 'string' && (PANEL_KINDS as readonly string[]).includes(value);
}

export interface LayoutSettings {
  area: Partial<Record<PanelKind, PanelArea>>;
  stack: Partial<Record<PanelKind, 'second'>>;
  width: Partial<Record<PanelKind, number>>;
  height: Partial<Record<PanelKind, number>>;
}

export const DEFAULT_LAYOUT: LayoutSettings = { area: {}, stack: {}, width: {}, height: {} };

export function panelArea(layout: LayoutSettings, kind: PanelKind): PanelArea {
  return layout.area[kind] ?? PANEL_SPECS[kind].area;
}

export function panelPlace(layout: LayoutSettings, kind: PanelKind): PanelPlace {
  return { area: panelArea(layout, kind), stack: layout.stack[kind] ?? 'first' };
}

export function withPanelPlace(layout: LayoutSettings, kind: PanelKind, { area, stack }: PanelPlace): LayoutSettings {
  const { [kind]: _, ...stacks } = layout.stack;
  return { ...layout, area: { ...layout.area, [kind]: area }, stack: stack === 'second' ? { ...stacks, [kind]: 'second' } : stacks };
}

export function panelSize(layout: LayoutSettings, kind: PanelKind, dimension: PanelDimension): number {
  return layout[dimension][kind] ?? PANEL_SPECS[kind][dimension].preferred;
}

export function readLayout(stored: unknown): LayoutSettings {
  const layout: LayoutSettings = { area: {}, stack: {}, width: {}, height: {} };
  if (typeof stored !== 'object' || stored === null) return layout;
  const areas = (stored as Record<string, unknown>).area;
  if (typeof areas === 'object' && areas !== null) {
    for (const [kind, area] of Object.entries(areas)) if (isPanelKind(kind) && isPanelArea(area)) layout.area[kind] = area;
  }
  const stacks = (stored as Record<string, unknown>).stack;
  if (typeof stacks === 'object' && stacks !== null) {
    for (const [kind, stack] of Object.entries(stacks)) if (isPanelKind(kind) && stack === 'second') layout.stack[kind] = stack;
  }
  for (const dimension of PANEL_DIMENSIONS) {
    const sizes = (stored as Record<string, unknown>)[dimension];
    if (typeof sizes !== 'object' || sizes === null) continue;
    for (const [kind, size] of Object.entries(sizes)) {
      if (isPanelKind(kind) && typeof size === 'number' && Number.isFinite(size)) layout[dimension][kind] = clampPanelSize(kind, dimension, size);
    }
  }
  return layout;
}

export type PanelId = Exclude<PanelKind, 'terminal'> | `terminal:${number}`;

export function terminalPanel(id: number): PanelId {
  return `terminal:${id}`;
}

export function terminalOf(panel: PanelId): number | undefined {
  return panel.startsWith('terminal:') ? Number(panel.slice('terminal:'.length)) : undefined;
}

export function kindOf(panel: PanelId): PanelKind {
  return terminalOf(panel) === undefined ? (panel as PanelKind) : 'terminal';
}

export function isPanelId(value: unknown): value is PanelId {
  if (typeof value !== 'string') return false;
  const terminal = /^terminal:(\d+)$/.exec(value);
  if (terminal) return Number.isSafeInteger(Number(terminal[1]));
  return isPanelKind(value) && !PANEL_SPECS[value].several;
}

export interface PanelStackState {
  panels: PanelId[];
  shown: PanelId | null;
}

export interface PanelAreaState extends PanelStackState {
  open: boolean;
  second?: PanelStackState;
}

export type SessionPanels = Record<PanelArea, PanelAreaState>;

export const DEFAULT_SESSION_PANELS: SessionPanels = {
  side: { panels: ['changes'], shown: 'changes', open: false },
  dock: { panels: [], shown: null, open: false },
};

const NO_STACK: PanelStackState = { panels: [], shown: null };

export function stackOf(area: PanelAreaState, stack: PanelStack): PanelStackState {
  return stack === 'first' ? { panels: area.panels, shown: area.shown } : (area.second ?? NO_STACK);
}

function withStack(area: PanelAreaState, stack: PanelStack, state: PanelStackState): PanelAreaState {
  if (stack === 'first') return { ...area, panels: state.panels, shown: state.shown };
  const { second: _, ...rest } = area;
  return state.panels.length ? { ...rest, second: state } : rest;
}

export function panelsIn(area: PanelAreaState): PanelId[] {
  return area.second ? [...area.panels, ...area.second.panels] : area.panels;
}

export function stacksShown(area: PanelAreaState): PanelStack[] {
  const shown = PANEL_STACKS.filter((stack) => stackOf(area, stack).panels.length > 0);
  return shown.length ? shown : ['first'];
}

function checkStack(value: Record<string, unknown>, area: PanelArea, seen: Set<PanelId>): PanelStackState {
  const { panels, shown } = value;
  if (!Array.isArray(panels)) throw new Error(`The ${area} area's Panels must be a list.`);
  for (const panel of panels) {
    if (!isPanelId(panel)) throw new Error(`"${String(panel)}" is not a Panel.`);
    if (seen.has(panel)) throw new Error(`Panel "${panel}" is open twice.`);
    seen.add(panel);
  }
  const list = panels as PanelId[];
  return { panels: list, shown: list.includes(shown as PanelId) ? (shown as PanelId) : (list[0] ?? null) };
}

export function checkSessionPanels(value: unknown): SessionPanels {
  if (typeof value !== 'object' || value === null) throw new Error("A Session's Panels must be an object with a side and a dock area.");
  const seen = new Set<PanelId>();
  const areas = {} as SessionPanels;
  for (const area of PANEL_AREAS) {
    const state = (value as Record<string, unknown>)[area];
    if (typeof state !== 'object' || state === null) throw new Error(`The ${area} area is missing from the Session's Panels.`);
    const { open, second } = state as Record<string, unknown>;
    const first = checkStack(state as Record<string, unknown>, area, seen);
    checkTrueOrFalse(open, `Whether the ${area} area is shown`);
    if (second !== undefined && (typeof second !== 'object' || second === null)) throw new Error(`The ${area} area's second stack must be an object.`);
    areas[area] = withStack({ ...first, open }, 'second', second ? checkStack(second as Record<string, unknown>, area, seen) : NO_STACK);
  }
  return areas;
}

export function withoutTerminals(panels: SessionPanels, ended: (terminal: number) => boolean = () => true): SessionPanels {
  let next = panels;
  for (const area of PANEL_AREAS) {
    for (const panel of panelsIn(panels[area])) {
      const terminal = terminalOf(panel);
      if (terminal !== undefined && ended(terminal)) next = withoutPanel(next, panel);
    }
  }
  return next;
}

export function sameSessionPanels(a: SessionPanels, b: SessionPanels): boolean {
  return PANEL_AREAS.every((area) => a[area].open === b[area].open && PANEL_STACKS.every((stack) => sameStack(stackOf(a[area], stack), stackOf(b[area], stack))));
}

function sameStack(a: PanelStackState, b: PanelStackState): boolean {
  return a.shown === b.shown && a.panels.length === b.panels.length && a.panels.every((panel, i) => panel === b.panels[i]);
}

export function sameLayout(a: LayoutSettings, b: LayoutSettings): boolean {
  const parts = new Set([...Object.keys(a), ...Object.keys(b)] as (keyof LayoutSettings)[]);
  return [...parts].every((part) => {
    const kinds = new Set([...Object.keys(a[part] ?? {}), ...Object.keys(b[part] ?? {})] as PanelKind[]);
    return [...kinds].every((kind) => a[part]?.[kind] === b[part]?.[kind]);
  });
}

export function placeOf(panels: SessionPanels, panel: PanelId): PanelPlace | undefined {
  for (const area of PANEL_AREAS) for (const stack of PANEL_STACKS) if (stackOf(panels[area], stack).panels.includes(panel)) return { area, stack };
  return undefined;
}

export function areaOf(panels: SessionPanels, panel: PanelId): PanelArea | undefined {
  return placeOf(panels, panel)?.area;
}

export function withoutPanel(panels: SessionPanels, panel: PanelId): SessionPanels {
  const place = placeOf(panels, panel);
  if (!place) return panels;
  const area = panels[place.area];
  const { panels: list, shown } = stackOf(area, place.stack);
  const at = list.indexOf(panel);
  const left = list.filter((p) => p !== panel);
  const next = withStack(area, place.stack, { panels: left, shown: shown === panel ? (left[Math.min(at, left.length - 1)] ?? null) : shown });
  return { ...panels, [place.area]: { ...next, open: next.open && panelsIn(next).length > 0 } };
}

export function withPanelAt(panels: SessionPanels, panel: PanelId, place: PanelPlace, { at, shown }: { at?: number; shown: boolean }): SessionPanels {
  const from = placeOf(panels, panel);
  const before = from && samePlace(from, place) ? stackOf(panels[from.area], from.stack).panels.indexOf(panel) : -1;
  const index = at !== undefined && before !== -1 && before < at ? at - 1 : at;
  const next = withoutPanel(panels, panel);
  const area = next[place.area];
  const stack = stackOf(area, place.stack);
  const list = [...stack.panels];
  list.splice(index === undefined ? list.length : Math.max(0, Math.min(index, list.length)), 0, panel);
  return { ...next, [place.area]: { ...withStack(area, place.stack, { panels: list, shown: shown ? panel : (stack.shown ?? panel) }), open: area.open || shown } };
}

export function withPanelShown(panels: SessionPanels, panel: PanelId, layout: LayoutSettings): SessionPanels {
  const at = placeOf(panels, panel);
  if (!at) return withPanelAt(panels, panel, panelPlace(layout, kindOf(panel)), { shown: true });
  const area = panels[at.area];
  const stack = stackOf(area, at.stack);
  return { ...panels, [at.area]: at.stack === 'first' ? { ...area, shown: panel, open: true } : { ...area, open: true, second: { ...stack, shown: panel } } };
}

const GIT_PANELS: readonly PanelKind[] = ['changes', 'merge-request', 'issue'];

export function isGitPanel(panel: PanelId): boolean {
  return GIT_PANELS.includes(kindOf(panel));
}

function gitPanelsIn(panels: SessionPanels): PanelId[] {
  return PANEL_AREAS.flatMap((area) => panelsIn(panels[area])).filter(isGitPanel);
}

function withoutGitPanels(panels: SessionPanels): SessionPanels {
  const { side, dock } = gitPanelsIn(panels).reduce(withoutPanel, panels);
  return { side: { ...side, open: panels.side.open }, dock: { ...dock, open: panels.dock.open } };
}

export function withGitPanelsOf(panels: SessionPanels, before: SessionPanels): SessionPanels {
  return gitPanelsIn(before).reduce((next, panel) => {
    const place = placeOf(before, panel);
    if (!place || placeOf(next, panel)) return next;
    return withPanelAt(next, panel, place, { at: stackOf(before[place.area], place.stack).panels.indexOf(panel), shown: false });
  }, panels);
}

export function servedPanels(panels: SessionPanels, { layout, ended, usesGit, browserOn }: { layout: LayoutSettings; ended: (terminal: number) => boolean; usesGit: boolean; browserOn: boolean }): SessionPanels {
  const offered = browserOn ? panels : withoutPanel(panels, 'browser');
  return inLayout(withoutTerminals(usesGit ? offered : withoutGitPanels(offered), ended), layout);
}

export function inLayout(panels: SessionPanels, layout: LayoutSettings): SessionPanels {
  let next = panels;
  for (const from of PANEL_AREAS) {
    for (const stack of PANEL_STACKS) {
      for (const panel of stackOf(panels[from], stack).panels) {
        const to = panelPlace(layout, kindOf(panel));
        if (samePlace(to, { area: from, stack })) continue;
        const source = next[from];
        next = withPanelAt(next, panel, to, { shown: source.open && stackOf(source, stack).shown === panel });
      }
    }
  }
  return next;
}
