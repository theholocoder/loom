import { ChevronDown, Columns2, Ellipsis, Maximize2, Minimize2, PanelBottom, PanelRight, Plus, Rows2, X, type LucideIcon } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type DragEvent as ReactDragEvent, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react';
import type { Project, Session, TerminalInfo } from '../shared/api';
import {
  areaOf,
  DEFAULT_LAYOUT,
  DEFAULT_SESSION_PANELS,
  dimensionOf,
  inLayout,
  kindOf,
  otherArea,
  PANEL_AREAS,
  PANEL_KINDS,
  PANEL_MAX_SIZE,
  PANEL_SPECS,
  panelArea,
  panelPlace,
  panelsIn,
  panelSize,
  placeOf,
  splitDimensionOf,
  stackOf,
  stacksShown,
  terminalOf,
  terminalPanel,
  withoutPanel,
  withPanelAt,
  withPanelPlace,
  sameLayout,
  samePlace,
  sameSessionPanels,
  type LayoutSettings,
  type PanelArea as PanelAreaName,
  type PanelAreaState,
  type PanelDimension,
  type PanelId,
  type PanelKind,
  type PanelPlace,
  type PanelStack,
  type SessionPanels,
  isGitPanel,
} from '../shared/panels';
import { ErrorText } from './ErrorText';
import { useApi, useTopic } from './api';
import { addToContextMenu, MenuButtonMenu, type ContextMenuSection } from './ContextMenu';
import { PANELS, usePanelOffering, type PanelBadge, type PanelOffering } from './panel-kinds';
import { useSessionPanels } from './panel-context';
import { Popover } from './Popover';
import { ResizeEdge } from './ResizeEdge';
import { shortcutLabel, useBindings } from './shortcuts';
import { useWindowLayout } from './WindowLayout';
import { isFreeEscape } from './escape';

export const AREA_LABELS: Record<PanelAreaName, string> = { side: 'Side area', dock: 'Dock' };
const STACK_SIDES: Record<PanelAreaName, Record<PanelStack, { where: string; way: string }>> = {
  side: { first: { where: 'top', way: 'up' }, second: { where: 'bottom', way: 'down' } },
  dock: { first: { where: 'left', way: 'left' }, second: { where: 'right', way: 'right' } },
};
const PANEL_DRAG_TYPE = 'application/x-loom-panel';

const DOCK_SHARE = 0.7;
const EMPTY_WIDTH = 360;
const START_SIZE = { cols: 80, rows: 24 };

export interface PanelsControl {
  ready: boolean;
  state: SessionPanels;
  drawer: boolean;
  sideShown: boolean;
  review?: PanelId;
  toggleReview(panel: PanelId): void;
  leaveReview(): void;
  closeDrawer(): void;
  error?: string;
  areaFor(kind: PanelKind): PanelAreaName;
  placeFor(kind: PanelKind): PanelPlace;
  focus?: PanelId;
  onFocused(): void;
  dragging?: PanelId;
  drag(panel: PanelId | undefined): void;
  moved?: PanelId;
  onMoved(): void;
  size(kind: PanelKind, dimension: PanelDimension): number;
  show(panel: PanelId): void;
  close(panel: PanelId): void;
  move(panel: PanelId): void;
  place(panel: PanelId, place: PanelPlace, at?: number): void;
  toggleArea(area: PanelAreaName): void;
  toggle(panel: PanelId): void;
  newTerminal(): void;
  add(kind: PanelKind, to: PanelPlace): void;
  toggleTerminal(): void;
  resize(kind: PanelKind, dimension: PanelDimension, size: number, done: boolean): void;
}

export function usePanels(sessionId: number, hasGit: boolean): PanelsControl {
  const { narrow } = useWindowLayout();
  const api = useApi();
  const stored = useTopic('panels', { sessionId });
  const [local, setLocal] = useState<SessionPanels>();
  useEffect(() => {
    if (stored) setLocal((pending) => (pending && sameSessionPanels(pending, stored) ? undefined : pending));
  }, [stored]);
  const layout = useLayout();
  const [error, setError] = useState<string>();
  const [focus, setFocus] = useState<PanelId>();
  const [moved, setMoved] = useState<PanelId>();
  const [dragging, setDragging] = useState<PanelId>();
  const [drawerOpen, setDrawerOpen] = useState(false);
  useEffect(() => setDrawerOpen(false), [narrow]);
  const [review, setReview] = useState<PanelId>();
  const reviewing = useRef(review);
  reviewing.current = review;
  useEffect(() => setReview(undefined), [sessionId, hasGit]);
  const opening = useRef(false);

  const current = local ?? stored ?? DEFAULT_SESSION_PANELS;
  const latest = useRef(current);
  latest.current = current;

  const save = (next: SessionPanels) => {
    latest.current = next;
    setLocal(next);
    api
      .invoke('sessions.setPanels', { id: sessionId, panels: next })
      .catch((e: unknown) => console.error("could not keep the Session's Panels:", e))
      .finally(() => setLocal((pending) => (pending === next ? undefined : pending)));
  };
  const loaded = useRef(false);
  loaded.current = !!stored;
  const update = (change: (state: SessionPanels) => SessionPanels): SessionPanels | undefined => {
    if (!loaded.current) return undefined;
    const next = change(latest.current);
    save(next);
    return next;
  };
  const lacksGit = (panel: PanelId) => !hasGit && isGitPanel(panel);
  const show = (panel: PanelId, layoutNow = layout.value) => {
    if (reviewing.current === panel || lacksGit(panel)) return;
    if (reviewing.current && (areaOf(latest.current, panel) ?? panelArea(layoutNow, kindOf(panel))) === 'side') setReview(undefined);
    const next = update((state) => showing(inLayout(state, layoutNow), panel, layoutNow));
    if (narrow && next && panelsIn(next.side).includes(panel)) setDrawerOpen(true);
  };
  const sideShownIn = (state: SessionPanels) => state.side.open && (!narrow || drawerOpen);
  const newTerminal = async (layoutNow = layout.value) => {
    if (opening.current) return;
    opening.current = true;
    setError(undefined);
    const area = panelArea(layoutNow, 'terminal');
    if (!latest.current[area].open) update((state) => ({ ...state, [area]: { ...state[area], open: true } }));
    if (area === 'side') {
      setReview(undefined);
      if (narrow) setDrawerOpen(true);
    }
    try {
      const terminal = await api.invoke('terminals.open', { sessionId, ...START_SIZE });
      show(terminalPanel(terminal.id), layoutNow);
      setFocus(terminalPanel(terminal.id));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      opening.current = false;
    }
  };
  const toggleArea = (area: PanelAreaName) => {
    const state = latest.current[area];
    if (area === 'side' && reviewing.current) {
      setReview(undefined);
      if (narrow) setDrawerOpen(true);
      if (!state.open) update((all) => ({ ...all, side: { ...all.side, open: true } }));
      return;
    }
    if (area === 'side' && narrow) {
      if (drawerOpen && state.open) return setDrawerOpen(false);
      setDrawerOpen(true);
      if (!state.open) update((all) => ({ ...all, side: { ...all.side, open: true } }));
      return;
    }
    if (state.open) return update((all) => ({ ...all, [area]: { ...all[area], open: false } }));
    if (area === 'dock' && !panelsIn(state).length && panelArea(layout.value, 'terminal') === 'dock') return void newTerminal();
    update((all) => ({ ...all, [area]: { ...all[area], open: true } }));
  };

  function place(panel: PanelId, to: PanelPlace, at?: number) {
    const from = placeOf(latest.current, panel);
    if (!loaded.current || !from) return;
    const kind = kindOf(panel);
    const was = panelPlace(layout.value, kind);
    const next = samePlace(was, to) ? layout.value : layout.setPlace(kind, to);
    if (reviewing.current && ((to.area === 'side' && from.area !== 'side') || reviewing.current === panel)) setReview(undefined);
    update((state) => showing(inLayout(withPanelAt(state, panel, to, { at, shown: true }), next), panel, next));
    if (narrow && from.area !== to.area) setDrawerOpen(to.area === 'side');
    setMoved(panel);
  }

  function add(kind: PanelKind, to: PanelPlace) {
    if (!loaded.current) return;
    const open = PANELS[kind].several ? undefined : placeOf(latest.current, kind as PanelId);
    if (open && !samePlace(open, to)) return place(kind as PanelId, to);
    const next = samePlace(panelPlace(layout.value, kind), to) ? layout.value : layout.setPlace(kind, to);
    if (next !== layout.value) update((state) => inLayout(state, next));
    if (PANELS[kind].several) return void newTerminal(next);
    show(kind as PanelId, next);
  }

  const sideShown = !review && sideShownIn(current);
  useEffect(() => {
    if (!current.side.open) setDrawerOpen(false);
  }, [current.side.open]);
  return {
    ready: !!stored,
    state: current,
    drawer: narrow,
    sideShown,
    closeDrawer: () => setDrawerOpen(false),
    review,
    toggleReview: (panel) => {
      if (lacksGit(panel) || areaOf(latest.current, panel) === 'dock') return;
      setDrawerOpen(false);
      setReview(reviewing.current === panel ? undefined : panel);
    },
    leaveReview: () => setReview(undefined),
    error,
    focus,
    onFocused: () => setFocus(undefined),
    moved,
    onMoved: () => setMoved(undefined),
    areaFor: (kind) => panelArea(layout.value, kind),
    placeFor: (kind) => panelPlace(layout.value, kind),
    // A tab gone mid-drag (its Terminal ended) never says the drag ended.
    dragging: dragging && placeOf(current, dragging) ? dragging : undefined,
    drag: setDragging,
    size: (kind, dimension) => panelSize(layout.value, kind, dimension),
    show,
    move: (panel) => {
      const from = areaOf(latest.current, panel);
      if (!loaded.current || !from) return;
      place(panel, { area: otherArea(from), stack: 'first' });
    },
    place,
    close: (panel) => {
      const terminal = terminalOf(panel);
      if (terminal !== undefined) api.invoke('terminals.close', { id: terminal }).catch((e: unknown) => setError((e as Error).message));
      else update((state) => withoutPanel(state, panel));
      if (reviewing.current === panel) setReview(undefined);
    },
    toggleArea,
    toggle: (panel) => {
      if (reviewing.current === panel) return setReview(undefined);
      const at = placeOf(latest.current, panel);
      const shown = at && (at.area === 'side' ? sideShownIn(latest.current) : latest.current[at.area].open);
      if (at && shown && stackOf(latest.current[at.area], at.stack).shown === panel) toggleArea(at.area);
      else show(panel);
    },
    newTerminal: () => void newTerminal(),
    add,
    toggleTerminal: () => {
      const area = panelArea(layout.value, 'terminal');
      const state = latest.current[area];
      const areaShown = area === 'side' ? !reviewing.current && sideShownIn(latest.current) : state.open;
      if (areaShown && document.activeElement?.closest(`.panel-area.${area} .terminal-host`)) {
        toggleArea(area);
        document.querySelector<HTMLElement>('.main .composer [aria-label="Prompt"]')?.focus();
        return;
      }
      const shownTerminal = stacksShown(state)
        .map((stack) => stackOf(state, stack).shown)
        .find((panel) => panel && terminalOf(panel) !== undefined);
      const shown = shownTerminal ?? panelsIn(state).findLast((panel) => terminalOf(panel) !== undefined);
      if (!shown) return void newTerminal();
      show(shown);
      setFocus(shown);
    },
    resize: layout.resize,
  };
}

function useLayout(): {
  value: LayoutSettings;
  resize: PanelsControl['resize'];
  setPlace(kind: PanelKind, place: PanelPlace): LayoutSettings;
} {
  const api = useApi();
  const stored = useTopic('settings')?.layout;
  const [local, setLocal] = useState<LayoutSettings>();
  useEffect(() => {
    if (stored) setLocal((pending) => (pending && sameLayout(pending, stored) ? undefined : pending));
  }, [stored]);
  const value = local ?? stored ?? DEFAULT_LAYOUT;
  const latest = useRef(value);
  latest.current = value;
  const keep = (next: LayoutSettings, saving: Promise<unknown> | undefined, what: string) => {
    latest.current = next;
    setLocal(next);
    saving?.catch((e: unknown) => {
      console.error(`could not keep the Panel ${what}:`, e);
      setLocal((pending) => (pending && sameLayout(pending, next) ? undefined : pending));
    });
  };
  return {
    value,
    resize: (kind, dimension, size, done) => {
      const next = { ...latest.current, [dimension]: { ...latest.current[dimension], [kind]: size } };
      keep(next, done ? api.invoke('settings.setPanelSize', { kind, dimension, size }) : undefined, 'size');
    },
    setPlace: (kind, place) => {
      const next = withPanelPlace(latest.current, kind, place);
      keep(next, api.invoke('settings.setPanelPlace', { kind, ...place }), 'place');
      return next;
    },
  };
}

function showing(state: SessionPanels, panel: PanelId, layout: LayoutSettings): SessionPanels {
  const at = placeOf(state, panel);
  if (!at) return withPanelAt(state, panel, panelPlace(layout, kindOf(panel)), { shown: true });
  const area = state[at.area];
  const stack = stackOf(area, at.stack);
  return { ...state, [at.area]: at.stack === 'first' ? { ...area, shown: panel, open: true } : { ...area, open: true, second: { ...stack, shown: panel } } };
}

function useLargest(area: PanelAreaName): number {
  const { sideMaxWidth, height } = useWindowLayout();
  return area === 'side' ? sideMaxWidth : Math.min(PANEL_MAX_SIZE.height, Math.floor(height * DOCK_SHARE));
}

interface PanelTab {
  label: string;
  icon: LucideIcon;
  badge?: PanelBadge;
}

function tabOf(panel: PanelId, session: Session, terminals: TerminalInfo[] | undefined): PanelTab {
  const kind = PANELS[kindOf(panel)];
  const terminal = terminalOf(panel);
  if (terminal !== undefined) return { label: terminals?.find((t) => t.id === terminal)?.title ?? kind.label, icon: kind.icon };
  return { label: kind.label, icon: kind.icon, badge: kind.badge?.(session) };
}

interface PanelChoice {
  label: string;
  icon: LucideIcon;
  run: () => void;
}

function choicesFor(area: PanelAreaName, stack: PanelStack | undefined, session: Session, offering: PanelOffering, control: PanelsControl): PanelChoice[] {
  return PANEL_KINDS.filter((kind) => PANELS[kind].offered?.(session, offering) ?? true).map((kind) => {
    const place = control.placeFor(kind);
    const to: PanelPlace = place.area === area && (!stack || place.stack === stack) ? place : { area, stack: stack ?? 'first' };
    return { label: PANELS[kind].label, icon: PANELS[kind].icon, run: () => control.add(kind, to) };
  });
}

export function PanelArea({
  area,
  session,
  project,
  terminals,
  control,
  onError,
}: {
  area: PanelAreaName;
  session: Session;
  project: Project | undefined;
  terminals: TerminalInfo[] | undefined;
  control: PanelsControl;
  onError: (message: string | undefined) => void;
}) {
  const state = control.state[area];
  const label = AREA_LABELS[area];
  const dimension = dimensionOf(area);
  const along = splitDimensionOf(area);
  const reviewing = area === 'side' ? control.review : undefined;
  const stacks = reviewing ? [placeOf(control.state, reviewing)?.stack ?? 'first'] : stacksShown(state);
  const twoStacks = stacks.length > 1;
  const kinds = stacks.flatMap((stack) => {
    const { shown } = stackOf(state, stack);
    return shown ? [kindOf(shown)] : [];
  });
  const largest = useLargest(area);
  const min = kinds.length ? Math.max(...kinds.map((kind) => PANEL_SPECS[kind][dimension].min)) : 0;
  const max = Math.max(min, largest);
  const size = kinds.length
    ? Math.max(...kinds.map((kind) => Math.min(Math.max(control.size(kind, dimension), min), max)))
    : area === 'side'
      ? Math.min(EMPTY_WIDTH, largest)
      : undefined;
  const drawer = area === 'side' && control.drawer && !reviewing;
  const id = `session-${area}`;
  const element = useRef<HTMLElement>(null);
  const extent = useExtent(element, along, twoStacks);
  const second = twoStacks && !reviewing ? stackOf(state, 'second').shown : null;
  const secondKind = second ? kindOf(second) : undefined;
  const firstShown = stackOf(state, 'first').shown;
  const firstMin = firstShown ? PANEL_SPECS[kindOf(firstShown)][along].min : 0;
  const secondEdge = secondKind && {
    kind: secondKind,
    min: PANEL_SPECS[secondKind][along].min,
    max: Math.max(PANEL_SPECS[secondKind][along].min, extent ? extent - firstMin : PANEL_MAX_SIZE[along]),
    preferred: PANEL_SPECS[secondKind][along].preferred,
  };
  const secondSize = secondEdge && Math.min(Math.max(control.size(secondEdge.kind, along), secondEdge.min), secondEdge.max);
  const { moved, onMoved } = control;
  const open = panelsIn(state);
  useEffect(() => {
    if (!moved || !open.includes(moved)) return;
    element.current?.querySelector<HTMLElement>(`#${tabIdOf(area, moved)}`)?.focus();
    onMoved();
  }, [moved, open.join()]);
  useDrawer(drawer, element, control.closeDrawer);
  useReview(!!reviewing, element, control.leaveReview);
  const Element = area === 'side' ? 'aside' : 'section';
  return (
    <>
    {drawer && <div className="drawer-scrim" aria-hidden="true" />}
    <Element
      ref={element}
      className={['panel-area', area, reviewing ? 'review' : drawer ? 'drawer' : '', twoStacks ? 'two-stacks' : ''].filter(Boolean).join(' ')}
      id={id}
      role={reviewing ? 'region' : undefined}
      aria-label={reviewing ? 'Review mode' : label}
      style={size === undefined || reviewing ? undefined : { [dimension]: size }}
    >
      {kinds.length > 0 && size !== undefined && !reviewing && (
        <ResizeEdge
          side={area === 'side' ? 'left' : 'top'}
          label={`Resize the ${label}`}
          controls={id}
          size={size}
          min={min}
          max={max}
          preferred={Math.max(...kinds.map((kind) => PANEL_SPECS[kind][dimension].preferred))}
          onResize={(to, done) => kinds.forEach((kind) => control.resize(kind, dimension, to, done))}
        />
      )}
      {stacks.map((stack, i) => (
        <PanelStackView
          key={stack}
          area={area}
          stack={stack}
          twoStacks={twoStacks}
          session={session}
          project={project}
          terminals={terminals}
          control={control}
          onError={onError}
          reviewing={reviewing}
          corner={area === 'side' ? i === 0 : i === stacks.length - 1}
          edge={stack === 'second' && secondEdge && secondSize !== undefined ? { ...secondEdge, size: secondSize } : undefined}
        />
      ))}
    </Element>
    </>
  );
}

function tabIdOf(area: PanelAreaName, panel: PanelId): string {
  return `${area}-tab-${panel.replace(':', '-')}`;
}

type DropTarget = { at: number } | { stack: PanelStack; half: boolean };

function sameDrop(a: DropTarget | undefined, b: DropTarget): boolean {
  if (!a) return false;
  if ('at' in a) return 'at' in b && a.at === b.at;
  return 'stack' in b && a.stack === b.stack && a.half === b.half;
}

function PanelStackView({
  area,
  stack,
  twoStacks,
  session,
  project,
  terminals,
  control,
  onError,
  reviewing,
  corner,
  edge,
}: {
  area: PanelAreaName;
  stack: PanelStack;
  twoStacks: boolean;
  session: Session;
  project: Project | undefined;
  terminals: TerminalInfo[] | undefined;
  control: PanelsControl;
  onError: (message: string | undefined) => void;
  reviewing: PanelId | undefined;
  corner: boolean;
  edge?: { kind: PanelKind; size: number; min: number; max: number; preferred: number };
}) {
  const areaState = control.state[area];
  const state = stackOf(areaState, stack);
  const tab = (panel: PanelId) => tabOf(panel, session, terminals);
  const { stateOf } = useSessionPanels();
  const offering = usePanelOffering();
  const canReview = (panel: PanelId) => {
    const kind = PANELS[kindOf(panel)];
    return !!kind.reviewable && (kind.canReview?.(stateOf(panel)) ?? true);
  };
  const render = (panel: PanelId) => PANELS[kindOf(panel)].render({ panel, session, project, terminals, control, onError });
  const areaLabel = AREA_LABELS[area];
  const sides = STACK_SIDES[area];
  const label = twoStacks ? `${areaLabel} Panels, ${sides[stack].where}` : `${areaLabel} Panels`;
  const areaId = `session-${area}`;
  const id = stack === 'first' ? areaId : `${areaId}-second`;
  const viewId = `${id}-view`;
  const tabId = (panel: PanelId) => tabIdOf(area, panel);
  const tabs = useRef<HTMLDivElement>(null);
  const fit = useTabOverflow(tabs);
  const step = (event: ReactKeyboardEvent) => {
    const { panels, shown } = state;
    if (!shown) return;
    const at = panels.indexOf(shown);
    const to = event.key === 'ArrowRight' ? at + 1 : event.key === 'ArrowLeft' ? at - 1 : event.key === 'Home' ? 0 : event.key === 'End' ? panels.length - 1 : undefined;
    if (to === undefined) return;
    event.preventDefault();
    const panel = panels[(to + panels.length) % panels.length]!;
    control.show(panel);
    tabs.current?.querySelector<HTMLElement>(`#${tabId(panel)}`)?.focus();
  };
  const other = otherArea(area);
  const otherStack: PanelStack = stack === 'first' ? 'second' : 'first';
  const SplitIcon = area === 'side' ? Rows2 : Columns2;
  const splits = (panel: PanelId) => !stackOf(areaState, otherStack).panels.length && state.panels.some((p) => kindOf(p) !== kindOf(panel));
  const menuFor = (panel: PanelId): ContextMenuSection[] => [
    [
      { label: `Move to the ${AREA_LABELS[other]}`, icon: other === 'dock' ? PanelBottom : PanelRight, run: () => control.move(panel) },
      ...(stackOf(areaState, otherStack).panels.length
        ? [{ label: `Move to the ${sides[otherStack].where} stack`, icon: SplitIcon, run: () => control.place(panel, { area, stack: otherStack }) }]
        : splits(panel)
          ? [{ label: `Split ${sides[otherStack].way}`, icon: SplitIcon, run: () => control.place(panel, { area, stack: otherStack }) }]
          : []),
      ...(area === 'side' && canReview(panel)
        ? [
            {
              label: 'Review mode',
              icon: Maximize2,
              run: () => {
                control.show(panel);
                control.toggleReview(panel);
              },
            },
          ]
        : []),
    ],
    [{ label: 'Close', icon: X, run: () => control.close(panel) }],
  ];
  const reviewable = area === 'side' && !reviewing && state.shown && canReview(state.shown) ? state.shown : undefined;
  const reviewBinding = useBindings().reviewChanges;
  const reviewShortcut = reviewBinding && shortcutLabel(reviewBinding);

  const [drop, setDrop] = useState<DropTarget>();
  const dragging = control.dragging;
  useEffect(() => {
    if (!dragging) setDrop(undefined);
  }, [dragging]);
  const target = dragging && drop;
  const over = (event: ReactDragEvent, to: DropTarget) => {
    takeDrop(event);
    setDrop((was) => (sameDrop(was, to) ? was : to));
  };
  const leave = (event: ReactDragEvent) => {
    if (leftFor(event)) setDrop(undefined);
  };
  const dropped = (event: ReactDragEvent, to: DropTarget) => {
    takeDrop(event);
    setDrop(undefined);
    control.drag(undefined);
    if (!dragging) return;
    if ('at' in to) control.place(dragging, { area, stack }, to.at);
    else control.place(dragging, { area, stack: to.stack });
  };
  const tabAt = (x: number) => {
    const shown = state.panels.filter((panel) => !fit.hidden.includes(panel));
    const before = shown.find((panel) => {
      const rect = tabs.current?.querySelector<HTMLElement>(`[data-panel="${panel}"]`)?.getBoundingClientRect();
      return rect && x < rect.left + rect.width / 2;
    });
    return before ? state.panels.indexOf(before) : state.panels.length;
  };
  const intoView = (event: ReactDragEvent): DropTarget => {
    if (twoStacks || !dragging || !state.panels.some((p) => kindOf(p) !== kindOf(dragging))) return { stack, half: false };
    const rect = event.currentTarget.getBoundingClientRect();
    const far = area === 'side' ? event.clientY > rect.top + rect.height / 2 : event.clientX > rect.left + rect.width / 2;
    const to: PanelStack = far ? 'second' : 'first';
    return { stack: to, half: to !== stack };
  };
  const dropBefore = target && 'at' in target ? state.panels[target.at] : undefined;
  const zone = target && 'stack' in target ? (target.half ? target.stack : 'whole') : undefined;

  return (
    <div
      className={['panel-stack', stack].join(' ')}
      id={stack === 'second' ? id : undefined}
      style={edge && !reviewing ? { [splitDimensionOf(area)]: edge.size } : undefined}
    >
      {edge && !reviewing && (
        <ResizeEdge
          side={area === 'side' ? 'top' : 'left'}
          label={`Resize the ${areaLabel}'s ${sides.second.where} stack`}
          controls={id}
          size={edge.size}
          min={edge.min}
          max={edge.max}
          preferred={edge.preferred}
          onResize={(to, done) => control.resize(edge.kind, splitDimensionOf(area), to, done)}
        />
      )}
      {reviewing ? (
        <ReviewHead tab={tab(reviewing)} onLeave={control.leaveReview} />
      ) : (
      <header
        className={target && 'at' in target ? 'panel-tabs-bar drop-target' : 'panel-tabs-bar'}
        onDragOver={dragging ? (event) => over(event, { at: tabAt(event.clientX) }) : undefined}
        onDragLeave={leave}
        onDrop={dragging ? (event) => dropped(event, { at: tabAt(event.clientX) }) : undefined}
      >
        <div ref={tabs} role="tablist" aria-label={label} className={fit.compact ? 'panel-tabs compact' : 'panel-tabs'} onKeyDown={step}>
          {state.panels.map((panel) => {
            const { label: tabLabel, icon: Icon, badge } = tab(panel);
            const selected = panel === state.shown;
            return (
              <span
                key={panel}
                className={['panel-tab', selected ? 'on' : '', panel === dropBefore ? 'drop-before' : '', panel === dragging ? 'dragged' : ''].filter(Boolean).join(' ')}
                data-panel={panel}
                data-selected={selected}
                style={fit.hidden.includes(panel) ? { display: 'none' } : undefined}
                draggable
                onDragStart={(event) => {
                  event.dataTransfer?.setData(PANEL_DRAG_TYPE, panel);
                  if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
                  control.drag(panel);
                }}
                onDragEnd={() => control.drag(undefined)}
                onContextMenu={(event) => addToContextMenu(event, ...menuFor(panel))}
              >
                <button
                  type="button"
                  role="tab"
                  id={tabId(panel)}
                  title={badge ? `${tabLabel}: ${badge.description}` : tabLabel}
                  aria-label={tabLabel}
                  aria-description={badge?.description}
                  aria-selected={selected}
                  aria-controls={viewId}
                  tabIndex={selected ? 0 : -1}
                  onClick={() => control.show(panel)}
                >
                  <Icon className="sm" />
                  <span className="label">{tabLabel}</span>
                  {badge && (
                    <span className="badge" aria-hidden="true">
                      {badge.text}
                    </span>
                  )}
                </button>
                <button className="icon-btn xs close" type="button" title={`Close ${tabLabel}`} aria-label={`Close ${tabLabel}`} onClick={() => control.close(panel)}>
                  <X />
                </button>
              </span>
            );
          })}
          {target && 'at' in target && target.at === state.panels.length && <span className="panel-tab-drop-end" aria-hidden="true" />}
        </div>
        {fit.hidden.length > 0 && <OverflowMenu hidden={fit.hidden as PanelId[]} tabOf={tab} onShow={control.show} />}
        <AddMenu area={areaLabel} choices={choicesFor(area, twoStacks ? stack : undefined, session, offering, control)} />
        <span className="grow" />
        {reviewable && (
          <button
            className="icon-btn sm"
            type="button"
            data-review-toggle
            title={`Review mode: give ${tab(reviewable).label} the main area (${reviewShortcut ? `${reviewShortcut}, ` : ''}Esc to come back)`}
            aria-label={`Review ${tab(reviewable).label}`}
            aria-keyshortcuts={reviewShortcut?.replaceAll(' ', '+')}
            onClick={() => control.toggleReview(reviewable)}
          >
            <Maximize2 />
          </button>
        )}
        {state.shown && <PanelMenu label={tab(state.shown).label} sections={menuFor(state.shown)} />}
        {corner && (
          <button className="icon-btn sm" type="button" title={`Hide the ${areaLabel}`} aria-label={`Hide the ${areaLabel}`} aria-controls={areaId} onClick={() => control.toggleArea(area)}>
            <X />
          </button>
        )}
      </header>
      )}
      <div
        className="panel-view"
        role={reviewing ? undefined : 'tabpanel'}
        id={viewId}
        aria-labelledby={!reviewing && state.shown ? tabId(state.shown) : undefined}
        aria-label={reviewing || state.shown ? undefined : areaLabel}
        onDragOver={dragging && !reviewing ? (event) => over(event, intoView(event)) : undefined}
        onDragLeave={leave}
        onDrop={dragging && !reviewing ? (event) => dropped(event, intoView(event)) : undefined}
      >
        {area === control.areaFor('terminal') && (!twoStacks || stack === control.placeFor('terminal').stack) && control.error && (
          <div className="panel-error" role="alert">
            <ErrorText text={control.error} />
          </div>
        )}
        {reviewing ? render(reviewing) : state.shown ? render(state.shown) : <div className="panel-empty">No Panels here. Add one with +, or drag a tab here.</div>}
        {zone && <div className={`panel-drop-zone ${zone}`} aria-hidden="true" />}
      </div>
    </div>
  );
}

export function PanelDropStrips({ control, shown }: { control: PanelsControl; shown: Record<PanelAreaName, boolean> }) {
  const [over, setOver] = useState<PanelAreaName>();
  const { dragging } = control;
  if (!dragging) return null;
  return (
    <>
      {PANEL_AREAS.filter((area) => !shown[area]).map((area) => (
        <div
          key={area}
          className={over === area ? `panel-drop-strip ${area} over` : `panel-drop-strip ${area}`}
          onDragOver={(event) => {
            takeDrop(event);
            setOver(area);
          }}
          onDragLeave={(event) => {
            if (leftFor(event)) setOver(undefined);
          }}
          onDrop={(event) => {
            takeDrop(event);
            setOver(undefined);
            control.drag(undefined);
            control.place(dragging, { area, stack: 'first' });
          }}
        >
          {area === 'side' ? <PanelRight className="sm" /> : <PanelBottom className="sm" />}
          <span>Move to the {AREA_LABELS[area]}</span>
        </div>
      ))}
    </>
  );
}

function takeDrop(event: ReactDragEvent) {
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
}

function leftFor(event: ReactDragEvent): boolean {
  return !(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget));
}

function useExtent(element: RefObject<HTMLElement | null>, dimension: PanelDimension, on: boolean): number | undefined {
  const [extent, setExtent] = useState<number>();
  useLayoutEffect(() => {
    const el = element.current;
    if (!on || !el || typeof ResizeObserver === 'undefined') return;
    const measure = () => setExtent((dimension === 'width' ? el.clientWidth : el.clientHeight) || undefined);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [element, dimension, on]);
  return extent;
}

function ReviewHead({ tab: { label, icon: Icon, badge }, onLeave }: { tab: PanelTab; onLeave: () => void }) {
  return (
    <header className="panel-tabs-bar review-head">
      <button className="icon-btn sm" type="button" data-review-toggle title="Leave Review mode (Esc)" aria-label="Leave Review mode" aria-keyshortcuts="Escape" onClick={onLeave}>
        <Minimize2 />
      </button>
      <Icon className="sm" />
      <b>{label}</b>
      {badge && (
        <span className="badge" title={badge.description}>
          {badge.text}
        </span>
      )}
      <span className="muted">in Review mode</span>
      <span className="grow" />
      <span className="muted review-hint">
        <kbd>Esc</kbd> to leave
      </span>
    </header>
  );
}

function useReview(reviewing: boolean, element: RefObject<HTMLElement | null>, leave: () => void) {
  const leaving = useRef(leave);
  leaving.current = leave;
  const first = useRef(true);
  const wasReviewing = useRef(reviewing);
  wasReviewing.current = reviewing;
  useEffect(
    () => () => {
      if (wasReviewing.current && (!document.activeElement || document.activeElement === document.body)) document.querySelector<HTMLElement>('.main .composer [aria-label="Prompt"]')?.focus();
    },
    [],
  );
  useEffect(() => {
    if (first.current) first.current = false;
    else if (!document.activeElement || document.activeElement === document.body) element.current?.querySelector<HTMLElement>('[data-review-toggle]')?.focus();
    if (!reviewing) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isFreeEscape(event)) return;
      event.preventDefault();
      leaving.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [reviewing]);
}

function useDrawer(drawer: boolean, element: RefObject<HTMLElement | null>, close: () => void) {
  const closing = useRef(close);
  closing.current = close;
  useEffect(() => {
    if (!drawer) return;
    const returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const area = element.current;
    if (area && !area.contains(document.activeElement)) area.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isFreeEscape(event)) return;
      event.preventDefault();
      closing.current();
    };
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target instanceof Element) || area?.contains(event.target) || event.target.closest('[aria-modal="true"], .popover, .page-window-scrim')) return;
      closing.current();
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('pointerdown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('pointerdown', onPointerDown);
      if (returnFocus?.isConnected && (!document.activeElement || document.activeElement === document.body || area?.contains(document.activeElement))) returnFocus.focus();
    };
  }, [drawer]);
}

function useTabOverflow(bar: RefObject<HTMLDivElement | null>): { compact: boolean; hidden: string[] } {
  const [fit, setFit] = useState<{ compact: boolean; hidden: string[] }>({ compact: false, hidden: [] });
  const measure = useCallback(() => {
    const el = bar.current;
    if (!el) return;
    const tabs = [...el.querySelectorAll<HTMLElement>('[data-panel]')];
    const was = { compact: el.classList.contains('compact'), display: tabs.map((tab) => tab.style.display) };
    el.classList.remove('compact');
    for (const tab of tabs) tab.style.display = '';
    const fits = () => el.scrollWidth <= el.clientWidth + 1;
    let compact = false;
    const hidden: string[] = [];
    if (!fits()) {
      compact = true;
      el.classList.add('compact');
      const inactive = tabs.filter((tab) => tab.dataset.selected !== 'true');
      while (!fits() && inactive.length) {
        const tab = inactive.pop()!;
        tab.style.display = 'none';
        hidden.unshift(tab.dataset.panel!);
      }
    }
    el.classList.toggle('compact', was.compact);
    tabs.forEach((tab, i) => (tab.style.display = was.display[i]!));
    setFit((prev) => (prev.compact === compact && prev.hidden.join() === hidden.join() ? prev : { compact, hidden }));
  }, [bar]);
  useLayoutEffect(measure);
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined' || !bar.current) return;
    const observer = new ResizeObserver(measure);
    observer.observe(bar.current.parentElement ?? bar.current);
    return () => observer.disconnect();
  }, [bar, measure]);
  return fit;
}

function OverflowMenu({ hidden, tabOf, onShow }: { hidden: PanelId[]; tabOf: (panel: PanelId) => PanelTab; onShow: (panel: PanelId) => void }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={trigger} className="icon-btn sm overflow" type="button" title="More tabs" aria-label={`${hidden.length} more ${hidden.length === 1 ? 'tab' : 'tabs'}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <ChevronDown />
        <span className="n">{hidden.length}</span>
      </button>
      {open && (
        <Popover anchor={trigger} role="menu" label="More tabs" onClose={() => setOpen(false)}>
          {hidden.map((panel) => {
            const { label, icon: Icon, badge } = tabOf(panel);
            return (
              <button
                key={panel}
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  onShow(panel);
                }}
              >
                <Icon className="sm" />
                {label}
                {badge && <span className="badge">{badge.text}</span>}
              </button>
            );
          })}
        </Popover>
      )}
    </>
  );
}

function PanelMenu({ label, sections }: { label: string; sections: ContextMenuSection[] }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={trigger} className="icon-btn sm" type="button" title={`${label}: more`} aria-label={`More for ${label}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Ellipsis />
      </button>
      {open && <MenuButtonMenu anchor={trigger} label={`More for ${label}`} sections={sections} onClose={() => setOpen(false)} />}
    </>
  );
}

function AddMenu({ area, choices }: { area: string; choices: PanelChoice[] }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  if (!choices.length) return null;
  return (
    <>
      <button ref={trigger} className="icon-btn sm" type="button" title="Add a Panel" aria-label={`Add a Panel to the ${area}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Plus />
      </button>
      {open && (
        <Popover anchor={trigger} role="menu" label={`Add a Panel to the ${area}`} onClose={() => setOpen(false)}>
          {choices.map(({ label, icon: Icon, run }) => (
            <button
              key={label}
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                run();
              }}
            >
              <Icon className="sm" />
              {label}
            </button>
          ))}
        </Popover>
      )}
    </>
  );
}
