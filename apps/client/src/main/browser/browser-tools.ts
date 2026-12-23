import type { Attachment, Server, Session } from '../../shared/api';
import { addressOf, isLocalSite, siteOf, type BrowserPage } from '../../shared/browser';
import type { Clock, TimerHandle } from '../clock';
import type { ToolAnswer } from '../environments/bridge-connection';
import type { Browser, Interruption, OpenPage } from './browser';
import { wordsOf } from './browser-words';
import { actionOf, WrongArguments } from './browser-arguments';
import { ElementGone, NoSuchOption } from './page-action';
import { pageContent } from './page-content';
import { linesOf, PageMoved } from './page-tree';
import { PageLate } from './time-limit';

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
const WAIT_S = 10;
const MAX_WAIT_S = 60;
const LOOK_AGAIN_MS = 300;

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
    browser_open: (session, args) => this.inTurn(session, () => this.showing(session, 'browser_open', args, () => this.open(session, args))),
    browser_snapshot: (session, args) => this.inTurn(session, () => this.showing(session, 'browser_snapshot', args, () => this.snapshot(session, args))),
    browser_act: (session, args) => this.inTurn(session, () => this.showing(session, 'browser_act', args, () => this.act(session, args))),
    browser_wait_for: (session, args) => this.inTurn(session, () => this.showing(session, 'browser_wait_for', args, () => this.waitFor(session, args))),
  };

  runStarted(sessionId: number): void {
    this.closedPanel.delete(sessionId);
  }

  whatOf = (sessionId: number, ref: string): string | undefined => this.options.browser.refsOf(sessionId).whatOf(ref);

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
      return erred(error instanceof Refusal || error instanceof WrongArguments ? error.message : `Loom couldn't do this: ${(error as Error).message}.`);
    }
  }

  private async showing(session: Session, tool: string, args: Args, act: () => Promise<ToolAnswer>): Promise<ToolAnswer> {
    const { browser } = this.options;
    if (browser.stateOf(session.id)?.control === 'agent') browser.shows(session.id, wordsOf(tool, args, (ref) => this.whatOf(session.id, ref)).doing);
    try {
      return await act();
    } finally {
      browser.shows(session.id, undefined);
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
      state && `control: ${state.control === 'user' ? `the user. ${USER_HAS_CONTROL}` : 'you'}`,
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
    this.checkControl(session);
    const page = browser.pageOf(session.id);
    if (page?.alert !== undefined) throw new Refusal(ALERT);
    if (!this.closedPanel.has(session.id)) await this.options.showPanel(session.id);
    const loaded = await this.within(LOAD_WAIT_MS, browser.open(session.id, address));
    if (browser.stateOf(session.id)?.control === 'user') throw new Refusal(TAKEN);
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
    const page = this.readyPage(session);
    this.checkSite(this.stateOf(session).url);
    const lines = await this.treeOf(session);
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

  private async act(session: Session, args: Args): Promise<ToolAnswer> {
    const { browser } = this.options;
    const page = this.readyPage(session);
    const { url } = this.stateOf(session);
    this.checkSite(url);
    this.checkControl(session);
    const refs = browser.refsOf(session.id);
    const action = actionOf(args, (ref) => {
      const found = refs.find(ref);
      if (!found) throw new Refusal(goneSaid(ref));
      return found.node;
    });
    const acting = (page.acting = new AbortController());
    const interrupted = new Promise<Interruption>((stop) => acting.signal.addEventListener('abort', () => stop(acting.signal.reason as Interruption)));
    const acted = page.view.act(action, acting.signal).then(() => this.settled(session));
    acted.catch(() => undefined);
    try {
      const interruption = await Promise.race([acted, interrupted]);
      if (interruption === 'taken') throw new Refusal(TAKEN);
      if (interruption === 'gone') this.checkProblem(this.stateOf(session));
    } catch (error) {
      if (error instanceof ElementGone) throw new Refusal(goneSaid(String(args.ref)));
      if (error instanceof NoSuchOption) return { ...said('The list has no such option. Its options:', pageContent(error.options.map((option) => `- ${option}`).join('\n'))), isError: true };
      if (error instanceof PageLate) throw new Refusal("The page didn't answer in time. The action may have worked: read the page with browser_snapshot before you try it again.");
      throw error;
    } finally {
      if (page.acting === acting) page.acting = undefined;
    }
    const state = this.stateOf(session);
    this.checkProblem(state);
    this.checkSite(state.url);
    const changes = [state.url !== url && `address: ${state.url}`, state.url !== url && state.title && `title: ${state.title}`, page.alert !== undefined && `alert: ${page.alert}`, ...this.errorsOf(page)].filter((line): line is string => !!line);
    return said(
      changes.length ? 'Done. What changed:' : "Done. The address didn't change, and the page logged no new error.",
      changes.length > 0 && pageContent(changes.join('\n')),
      state.loading && 'The page is still loading.',
      page.alert !== undefined && ALERT,
    );
  }

  private async settled(session: Session): Promise<undefined> {
    await this.within(LOAD_WAIT_MS, this.options.browser.until(session.id, (state) => !state?.loading));
    return undefined;
  }

  private async waitFor(session: Session, args: Args): Promise<ToolAnswer> {
    const { clock } = this.options;
    const text = typeof args.text === 'string' ? args.text.trim() : '';
    const element = typeof args.element === 'string' ? args.element.trim() : '';
    const address = typeof args.address === 'string' ? args.address.trim() : '';
    if ([text, element, address].filter(Boolean).length !== 1) throw new Refusal('Give one thing to wait for: a text, an element or an address.');
    const seconds = typeof args.seconds === 'number' && args.seconds > 0 ? Math.min(args.seconds, MAX_WAIT_S) : WAIT_S;
    const until = clock.now() + seconds * 1000;
    const there = async () => {
      this.checkSite(this.readyState(session).url);
      if (address) return this.stateOf(session).url.includes(address);
      const lines = await this.treeOf(session).catch((error: unknown) => {
        if (error instanceof PageMoved) return undefined;
        throw error;
      });
      if (!lines) return undefined;
      return lines.some((line) => (text ? line.includes(JSON.stringify(text).slice(1, -1)) : line.trimStart().startsWith(`- ${element}`)));
    };
    const wanted = args.gone !== true;
    while ((await there()) !== wanted) {
      if (clock.now() >= until) return { ...said(`Not after ${seconds} seconds. Read the page with browser_snapshot to see what it shows.`), isError: true };
      await new Promise<void>((done) => void clock.setTimeout(done, LOOK_AGAIN_MS));
    }
    return said(wanted ? 'It is there.' : 'It is gone.');
  }

  private async treeOf(session: Session): Promise<string[]> {
    const page = this.readyPage(session);
    const refs = this.options.browser.refsOf(session.id);
    const frames = await page.view.read();
    this.checkSite(frames[0]?.url ?? '');
    return linesOf(frames.filter(({ url }) => this.mayUse(url)), (node) => refs.refOf(node));
  }

  private readyState(session: Session): BrowserPage {
    this.readyPage(session);
    return this.stateOf(session);
  }

  private readyPage(session: Session): OpenPage {
    this.checkProblem(this.stateOf(session));
    const page = this.options.browser.pageOf(session.id);
    if (!page) throw new Refusal(NO_PAGE);
    if (page.alert !== undefined) throw new Refusal(ALERT);
    return page;
  }

  private checkControl(session: Session): void {
    if (this.options.browser.stateOf(session.id)?.control === 'user') throw new Refusal(USER_HAS_CONTROL);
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

const USER_HAS_CONTROL = "The user has control of the page. You can read it, but not use it, until they give it back. Don't try again: end your turn, or carry on with other work.";

const TAKEN = `The user took control of the page while you were using it, so this may be half done. ${USER_HAS_CONTROL}`;

const goneSaid = (ref: string) => `The element ${ref} is gone, or the page has changed since you read it. Read the page again with browser_snapshot for new references.`;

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
