import { areaOf, PANEL_AREAS, panelsIn, placeOf, stackOf, terminalOf, withoutPanel, withPanelAt, type PanelId, type PanelPlace, type SessionPanels } from '../../shared/panels';

type Listener = (panels: SessionPanels) => void;

export class OwnerPanels {
  private readonly served = new Map<number, SessionPanels>();
  private readonly arranged = new Map<number, SessionPanels>();
  private readonly listeners = new Map<number, Set<Listener>>();

  watch(sessionId: number, listener: Listener): () => void {
    const listeners = this.listeners.get(sessionId) ?? new Set();
    this.listeners.set(sessionId, listeners.add(listener));
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0 && this.listeners.get(sessionId) === listeners) this.listeners.delete(sessionId);
    };
  }

  shownHere(sessionId: number, served: SessionPanels): SessionPanels {
    const before = this.served.get(sessionId);
    const arranged = this.arranged.get(sessionId);
    this.served.set(sessionId, served);
    if (!before || !arranged) return withoutPanel(served, 'browser');
    const next = following(arranged, before, served);
    this.arranged.set(sessionId, next);
    return next;
  }

  arrange(sessionId: number, panels: SessionPanels): SessionPanels {
    const sent = this.withItsBrowser(sessionId, panels);
    this.arranged.set(sessionId, panels);
    for (const listener of [...(this.listeners.get(sessionId) ?? [])]) listener(panels);
    return sent;
  }

  private withItsBrowser(sessionId: number, panels: SessionPanels): SessionPanels {
    const served = this.served.get(sessionId);
    const place = served && placeOf(served, 'browser');
    if (!served || !place) return panels;
    const at = stackOf(served[place.area], place.stack).panels.indexOf('browser');
    const before = this.arranged.get(sessionId) ?? withoutPanel(served, 'browser');
    return withPanelAt(panels, 'browser', place, { at, shown: isShown(served, 'browser') && sameShown(before, panels, place) });
  }
}

function allIn(panels: SessionPanels): PanelId[] {
  return PANEL_AREAS.flatMap((area) => panelsIn(panels[area]));
}

function isShown(panels: SessionPanels, panel: PanelId): boolean {
  const place = placeOf(panels, panel);
  return !!place && panels[place.area].open && stackOf(panels[place.area], place.stack).shown === panel;
}

function sameShown(a: SessionPanels, b: SessionPanels, { area, stack }: PanelPlace): boolean {
  return a[area].open === b[area].open && stackOf(a[area], stack).shown === stackOf(b[area], stack).shown;
}

function following(arranged: SessionPanels, before: SessionPanels, served: SessionPanels): SessionPanels {
  const closed = allIn(arranged).filter((panel) => !areaOf(served, panel) && (terminalOf(panel) !== undefined || areaOf(before, panel)));
  const kept = closed.reduce(withoutPanel, arranged);
  const opened = allIn(served).filter((panel) => panel !== 'browser' && !areaOf(before, panel) && !areaOf(kept, panel));
  return opened.reduce((panels, panel) => withPanelAt(panels, panel, placeOf(served, panel)!, { shown: isShown(served, panel) }), kept);
}
