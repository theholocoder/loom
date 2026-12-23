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
    return withPanelAt(panels, 'browser', place, { at, shown: false });
  }
}
