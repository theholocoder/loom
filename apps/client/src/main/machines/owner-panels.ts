import { placeOf, stackOf, withoutPanel, withPanelAt, type SessionPanels } from '../../shared/panels';

export class OwnerPanels {
  private readonly served = new Map<number, SessionPanels>();

  withoutBrowser(sessionId: number, panels: SessionPanels): SessionPanels {
    this.served.set(sessionId, panels);
    return withoutPanel(panels, 'browser');
  }

  withItsBrowser(sessionId: number, panels: SessionPanels): SessionPanels {
    const before = this.served.get(sessionId);
    const place = before && placeOf(before, 'browser');
    if (!before || !place) return panels;
    const at = stackOf(before[place.area], place.stack).panels.indexOf('browser');
    const area = before[place.area];
    const wasShown = area.open && stackOf(area, place.stack).shown === 'browser';
    const served = withoutPanel(before, 'browser')[place.area];
    const untouched = panels[place.area].open === served.open && stackOf(panels[place.area], place.stack).shown === stackOf(served, place.stack).shown;
    return withPanelAt(panels, 'browser', place, { at, shown: wasShown && untouched });
  }
}
