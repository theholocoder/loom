import type { Page, PageEngine, PageEvents } from '../../src/main/browser/page';
import type { Rect } from '../../src/shared/browser';
import { startMain, tempMachine, waitFor, type AcpTurn, type MainHarness } from './harness';
import { DEFAULT_SESSION_PANELS, withPanelAt, type SessionPanels } from '../../src/shared/panels';

export class StandInPage implements Page {
  readonly loaded: string[] = [];
  reloads = 0;
  placed: Array<{ rect?: Rect; visible: boolean }> = [];
  closed = false;

  constructor(readonly events: PageEvents) {}

  load(url: string): void {
    this.loaded.push(url);
    this.events.loading(true);
    this.events.navigated(url);
    this.events.loading(false);
  }

  reload(): void {
    this.reloads++;
  }

  place(rect: Rect | undefined, visible: boolean): void {
    this.placed.push({ rect, visible });
  }

  async still(): Promise<Uint8Array> {
    return new Uint8Array([1]);
  }

  close(): void {
    this.closed = true;
  }
}

export class StandInBrowser implements PageEngine {
  readonly pages: StandInPage[] = [];
  cleared = 0;

  open(events: PageEvents): Page {
    const page = new StandInPage(events);
    this.pages.push(page);
    return page;
  }

  async clearData(): Promise<void> {
    this.cleared++;
  }

  get page(): StandInPage {
    return this.pages.at(-1)!;
  }
}

export const WITH_BROWSER: SessionPanels = withPanelAt(DEFAULT_SESSION_PANELS, 'browser', { area: 'side', stack: 'first' }, { shown: true });

export async function withBrowser({ turns = [{ chunks: ['Done.'] }], on = true, sessions = 1 }: { turns?: AcpTurn[]; on?: boolean; sessions?: number } = {}) {
  const machine = tempMachine();
  const checkout = machine.gitClone(machine.gitOrigin('shop', 'main'), 'shop');
  machine.installOpencode({ version: 'opencode v2.1.4', integrations: [{ id: 'anthropic', name: 'Anthropic', connections: [{ type: 'api' }] }], acp: { turns } });
  const browser = new StandInBrowser();
  const main = await startMain({ machine, browser });
  await waitFor(main.api, 'environments', (all) => all.some((e) => e.agents?.some((a) => a.state === 'ready')));
  if (on) await main.api.invoke('settings.set', { browser: true });
  const project = await main.api.invoke('projects.link', { path: checkout });
  const ids: number[] = [];
  for (let i = 0; i < sessions; i++) ids.push((await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Look at the page' })).id);
  return { main, browser, project, id: ids[0]!, ids };
}

export const pageOf = (main: MainHarness, sessionId: number) => waitFor(main.api, 'browserPage', () => true, { sessionId });
