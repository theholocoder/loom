import type { Attachment, Server, Session } from '../../shared/api';
import { addressOf, isLocalSite, siteOf, type BrowserPage } from '../../shared/browser';
import type { Clock, TimerHandle } from '../clock';
import type { ToolAnswer } from '../environments/bridge-connection';
import type { Browser, OpenPage } from './browser';
import { pageContent } from './page-content';
import { linesOf } from './page-tree';

export interface BrowserToolsOptions {
  browser: Browser;
  clock: Clock;
  on: () => boolean;
  servers: (sessionId: number) => Promise<Server[]>;
  showPanel: (sessionId: number) => Promise<void>;
  keepScreenshot: (sessionId: number, image: Uint8Array) => Promise<Attachment>;
}

type Args = Record<string, unknown>;

const LOAD_WAIT_MS = 15_000;
const MAX_TREE = 40_000;
const MAX_LISTED_SERVERS = 20;

const erred = (text: string): ToolAnswer => ({ text, isError: true });
const said = (...lines: (string | undefined | null | false)[]): ToolAnswer => ({ text: lines.filter(Boolean).join('\n'), isError: false });

class Refusal extends Error {}

const NO_PAGE = 'No page is open. Open one with browser_open.';

export class BrowserTools {
  private readonly queues = new Map<number, Promise<unknown>>();
  private readonly closedPanel = new Set<number>();
  private readonly screenshots = new Map<number, Attachment[]>();

  constructor(private readonly options: BrowserToolsOptions) {}

  readonly tools: Record<string, (session: Session, args: Args) => Promise<ToolAnswer>> = {
    browser_status: (session) => this.attempt(() => this.status(session)),
    browser_open: (session, args) => this.inTurn(session, () => this.open(session, args)),
    browser_snapshot: (session, args) => this.inTurn(session, () => this.snapshot(session, args)),
  };

  runStarted(sessionId: number): void {
    this.closedPanel.delete(sessionId);
  }

  whatOf = (sessionId: number, ref: string): string | undefined => this.options.browser.refsOf(sessionId).find(ref)?.what;

  panelToggled(sessionId: number, shown: boolean): void {
    if (shown) this.closedPanel.delete(sessionId);
    else this.closedPanel.add(sessionId);
  }

  takeScreenshots(sessionId: number): Attachment[] {
    const taken = this.screenshots.get(sessionId) ?? [];
    this.screenshots.delete(sessionId);
    return taken;
  }

  private inTurn(session: Session, act: () => Promise<ToolAnswer>): Promise<ToolAnswer> {
    const before = this.queues.get(session.id) ?? Promise.resolve();
    const turn = before.then(() => this.attempt(act));
    this.queues.set(session.id, turn);
    void turn.then(() => this.queues.get(session.id) === turn && this.queues.delete(session.id));
    return turn;
  }

  private async attempt(act: () => Promise<ToolAnswer>): Promise<ToolAnswer> {
    if (!this.options.on()) return erred('Loom refused this call: the browser is turned off in Settings.');
    try {
      return await act();
    } catch (error) {
      return erred(error instanceof Refusal ? error.message : `Loom couldn't do this: ${(error as Error).message}`);
    }
  }

  private async status(session: Session): Promise<ToolAnswer> {
    const { browser } = this.options;
    const state = browser.stateOf(session.id);
    const page = browser.pageOf(session.id);
    const servers = await this.options.servers(session.id).catch(() => []);
    const size = page?.view.size();
    return said(
      state ? pageContent([`address: ${state.url}`, state.title && `title: ${state.title}`, page?.alert !== undefined && `alert: ${page.alert}`].filter(Boolean).join('\n')) : NO_PAGE,
      state && `state: ${stateSaid(state)}`,
      size && `size: ${size.width} x ${size.height}`,
      page?.alert !== undefined && ALERT,
      servers.length > 0 ? `This Session's Servers:\n${servers.slice(0, MAX_LISTED_SERVERS).map(serverSaid).join('\n')}` : "This Session has no Server running that Loom knows of.",
    );
  }

  private async open(session: Session, args: Args): Promise<ToolAnswer> {
    const { browser } = this.options;
    const asked = typeof args.address === 'number' ? String(args.address) : args.address;
    if (typeof asked !== 'string') throw new Refusal('Give the address to open, such as http://localhost:3000, or a port, such as 3000.');
    const address = addressOf(asked);
    this.checkSite(address);
    const page = browser.pageOf(session.id);
    if (page?.alert !== undefined) throw new Refusal(ALERT);
    if (!this.closedPanel.has(session.id)) await this.options.showPanel(session.id);
    const loaded = await this.within(LOAD_WAIT_MS, browser.open(session.id, address));
    const state = this.stateOf(session);
    this.checkProblem(state);
    this.checkSite(state.url);
    const errors = this.errorsOf(browser.pageOf(session.id));
    return said(
      loaded ? 'The page is open. Read it with browser_snapshot.' : `The page is still loading after ${LOAD_WAIT_MS / 1000} seconds. Read what it shows so far with browser_snapshot.`,
      this.closedPanel.has(session.id) && "The user closed the Browser Panel during this run, so it stays closed and the page runs out of their sight. Don't tell them to look at it.",
      pageContent([`address: ${state.url}`, state.title && `title: ${state.title}`, ...errors].filter(Boolean).join('\n')),
    );
  }

  private async snapshot(session: Session, args: Args): Promise<ToolAnswer> {
    const { browser } = this.options;
    const page = browser.pageOf(session.id);
    this.checkProblem(this.stateOf(session));
    if (!page) throw new Refusal(NO_PAGE);
    if (page.alert !== undefined) throw new Refusal(ALERT);
    this.checkSite(this.stateOf(session).url);
    const refs = browser.refsOf(session.id);
    const frames = await page.view.read();
    this.checkSite(frames[0]?.url ?? '');
    const lines = linesOf(frames.filter(({ url }) => this.mayUse(url)), (node) => refs.refOf(node));
    const image = args.image === true ? await page.view.screenshot() : undefined;
    const state = this.stateOf(session);
    this.checkSite(state.url);
    const errors = this.errorsOf(page);
    if (image) this.screenshots.set(session.id, [...(this.screenshots.get(session.id) ?? []), await this.options.keepScreenshot(session.id, image)]);
    return {
      ...said(
        state.loading && 'The page is still loading.',
        pageContent([`address: ${state.url}`, state.title && `title: ${state.title}`, ...errors, 'page:', treeSaid(lines)].filter(Boolean).join('\n')),
      ),
      ...(image && { image: { mimeType: 'image/png', data: Buffer.from(image).toString('base64') } }),
    };
  }

  private checkSite(address: string): void {
    if (this.mayUse(address)) return;
    const site = siteOf(address);
    throw new Refusal(`You can only use pages served on this machine, such as localhost, not ${site ?? 'this page'}.`);
  }

  private mayUse(address: string): boolean {
    const site = siteOf(address);
    return site !== undefined && isLocalSite(site);
  }

  private stateOf(session: Session): BrowserPage {
    const state = this.options.browser.stateOf(session.id);
    if (!state) throw new Refusal(NO_PAGE);
    return state;
  }

  private checkProblem({ problem }: BrowserPage): void {
    if (problem?.kind === 'crashed') throw new Refusal('The page crashed. Open it again with browser_open.');
    if (problem?.kind === 'closed') throw new Refusal('The page closed itself. Open it again with browser_open.');
    if (problem?.kind === 'unreachable') throw new Refusal(`The page can't be reached: ${problem.why}. Loom opens it from the user's own machine: check that the Server is running and that its port can be reached from there.`);
  }

  private errorsOf(page: OpenPage | undefined): string[] {
    const { lines, missing } = page?.errors.read((site) => site === undefined || isLocalSite(site)) ?? { lines: [], missing: false };
    if (!lines.length && !missing) return [];
    return ['errors and failed requests since the last read:', ...lines.map((line) => `- ${line.replaceAll('\n', '\n  ')}`), ...(missing ? ['- (the page had more of them than Loom keeps: some are missing)'] : [])];
  }

  private async within(ms: number, work: Promise<void>): Promise<boolean> {
    const { clock } = this.options;
    let timer: TimerHandle | undefined;
    const late = new Promise<false>((resolve) => (timer = clock.setTimeout(() => resolve(false), ms)));
    try {
      return await Promise.race([work.then(() => true as const), late]);
    } finally {
      if (timer !== undefined) clock.clearTimeout(timer);
    }
  }
}

const ALERT = 'An alert of the page is open and blocks it. Only the user can answer it for now: tell them, and end your turn or carry on with other work.';

function stateSaid({ loading, problem }: BrowserPage): string {
  if (problem?.kind === 'crashed') return 'crashed';
  if (problem?.kind === 'closed') return 'closed by itself';
  if (problem?.kind === 'unreachable') return `can't be reached (${problem.why})`;
  return loading ? 'loading' : 'loaded';
}

function serverSaid({ name, ports }: Server): string {
  return `- ${name}: ${ports.length ? ports.map((port) => `http://localhost:${port}`).join(', ') : 'no port'}`;
}

function treeSaid(lines: string[]): string {
  if (!lines.length) return '- (the page is empty)';
  let size = 0;
  const kept = lines.findIndex((line) => (size += line.length + 1) > MAX_TREE);
  if (kept < 0) return lines.join('\n');
  return `${lines.slice(0, kept).join('\n')}\n- (${lines.length - kept} more lines are left out: the page is too long)`;
}
