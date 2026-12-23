import type { Attachment, Server, Session } from '../../shared/api';
import { addressOf, siteOf, siteSaid, type BrowserPage, type PageAlert } from '../../shared/browser';
import type { Clock, TimerHandle } from '../clock';
import type { ToolAnswer } from '../environments/bridge-connection';
import type { Browser, Interruption, OpenPage } from './browser';
import { wordsOf } from './browser-words';
import { actionOf, sizeOf, WrongArguments } from './browser-arguments';
import type { Evaluated } from './page';
import { ElementGone, NoSuchOption } from './page-action';
import { IMAGE_IS_CONTENT, markOf, pageContent } from './page-content';
import { linesOf, PageMoved } from './page-tree';
import type { SiteAccess, SiteAnswer } from './site-access';
import { queue } from '../queue';
import { PageBusy, PageLate } from './time-limit';

export interface BrowserToolsOptions {
  browser: Browser;
  sites: SiteAccess;
  clock: Clock;
  on: () => boolean;
  servers: (sessionId: number) => Promise<Server[]>;
  showPanel: (sessionId: number) => Promise<void>;
  keepScreenshot: (sessionId: number, image: Uint8Array) => Promise<Attachment>;
  subagentRuns: (sessionId: number) => boolean;
}

export interface ScreenshotTaker {
  output?: string;
  subagent: boolean;
}

interface Screenshot {
  image: Attachment;
  mark: string | undefined;
  surelyMain: boolean;
}

type Args = Record<string, unknown>;

const CALL_MS = 7 * 60_000;
const LOAD_WAIT_MS = 15_000;
const MAX_LOOM_LINES = 5;
const MAX_TREE = 40_000;
const MAX_LISTED_SERVERS = 20;
const WAIT_S = 10;
const MAX_WAIT_S = 60;
const LOOK_AGAIN_MS = 300;
const MAX_VALUE = 64 * 1024;

const erred = (text: string): ToolAnswer => ({ text, isError: true });
type Line = string | undefined | null | false;

const linesSaid = (...lines: Line[]) => lines.filter(Boolean).join('\n');
const said = (...lines: Line[]): ToolAnswer => ({ text: linesSaid(...lines), isError: false });
const pageSaid = (address: string, title: string, ...more: Line[]) => pageContent(linesSaid(`address: ${address}`, title && `title: ${title}`, ...more));

class Refusal extends Error {}

const NO_PAGE = 'No page is open. Open one with browser_open.';
const NO_ALERT = 'No alert is open on the page: there is nothing to answer.';

export class BrowserTools {
  private readonly queues = new Map<number, Promise<ToolAnswer>>();
  private readonly stops = new Map<number, number>();
  private readonly closedPanel = new Set<number>();
  private readonly screenshots = new Map<number, Screenshot[]>();

  constructor(private readonly options: BrowserToolsOptions) {}

  readonly tools: Record<string, (session: Session, args: Args) => Promise<ToolAnswer>> = {
    browser_status: (session) => this.attempt(() => this.status(session)),
    browser_open: this.onPage('browser_open', (...call) => this.open(...call)),
    browser_snapshot: (session, args) => {
      const surelyMain = !this.options.subagentRuns(session.id);
      return this.onPage('browser_snapshot', (...call) => this.snapshot(surelyMain, ...call))(session, args);
    },
    browser_act: this.onPage('browser_act', (...call) => this.act(...call)),
    browser_wait_for: this.onPage('browser_wait_for', (...call) => this.waitFor(...call)),
    browser_evaluate: this.onPage('browser_evaluate', (...call) => this.evaluate(...call)),
    browser_resize: this.onPage('browser_resize', (...call) => this.resize(...call)),
    browser_dialog: this.onPage('browser_dialog', (...call) => this.dialog(...call)),
  };

  on(): boolean {
    return this.options.on();
  }

  runStarted(sessionId: number): void {
    this.closedPanel.delete(sessionId);
    this.options.sites.runStarted(sessionId);
  }

  runStopped(sessionId: number): void {
    this.stops.set(sessionId, (this.stops.get(sessionId) ?? 0) + 1);
    this.options.browser.runStopped(sessionId);
  }

  whatOf = (sessionId: number, ref: string): string | undefined => this.options.browser.refsOf(sessionId).whatOf(ref);

  panelToggled(sessionId: number, shown: boolean): void {
    if (shown) this.closedPanel.delete(sessionId);
    else this.closedPanel.add(sessionId);
  }

  takeScreenshots(sessionId: number, { output, subagent }: ScreenshotTaker): Attachment[] {
    const pending = this.screenshots.get(sessionId) ?? [];
    const taken = pending.filter(({ mark, surelyMain }) => (mark !== undefined && output?.includes(mark)) || (surelyMain && !subagent));
    const left = pending.filter((screenshot) => !taken.includes(screenshot));
    if (left.length) this.screenshots.set(sessionId, left);
    else this.screenshots.delete(sessionId);
    return taken.map(({ image }) => image);
  }

  private onPage(tool: string, act: (session: Session, args: Args, until: number) => Promise<ToolAnswer>) {
    return (session: Session, args: Args) => this.inTurn(session, (until) => this.showing(session, tool, args, () => act(session, args, until)));
  }

  private inTurn(session: Session, act: (until: number) => Promise<ToolAnswer>): Promise<ToolAnswer> {
    const { clock } = this.options;
    const until = clock.now() + CALL_MS;
    const stops = this.stops.get(session.id);
    return queue(this.queues, session.id, () =>
      this.attempt(() => {
        if (this.stops.get(session.id) !== stops) throw new Refusal(STOPPED);
        if (clock.now() >= until) throw new Refusal('This call waited too long behind another one, so Loom did nothing. Call it again if you still need it.');
        return act(until);
      }),
    );
  }

  private async attempt(act: () => Promise<ToolAnswer>): Promise<ToolAnswer> {
    if (!this.on()) return erred('Loom refused this call: the browser is turned off in Settings.');
    try {
      return await act();
    } catch (error) {
      return erred(error instanceof Refusal || error instanceof WrongArguments ? error.message : `Loom couldn't do this: ${(error as Error).message}.`);
    }
  }

  private async showing(session: Session, tool: string, args: Args, act: () => Promise<ToolAnswer>): Promise<ToolAnswer> {
    const { browser } = this.options;
    if (browser.stateOf(session.id)?.control === 'agent') browser.shows(session.id, wordsOf(tool, args, (ref) => this.whatOf(session.id, ref)).doing);
    browser.callStarted(session.id);
    try {
      return await act();
    } finally {
      browser.callEnded(session.id);
      browser.shows(session.id, undefined);
    }
  }

  private async status(session: Session): Promise<ToolAnswer> {
    const { browser, sites } = this.options;
    const servers = await this.options.servers(session.id).catch(() => []);
    const state = browser.stateOf(session.id);
    const page = browser.pageOf(session.id);
    const site = page?.site ?? (state ? siteOf(state.url) : undefined);
    const mayRead = sites.may(session.id, site);
    const size = page?.view.size();
    return said(
      !state ? NO_PAGE : mayRead ? pageSaid(page?.view.address() || state.url, state.title, page && state.alert && this.alertSaid(session, page, state.alert)) : `site: ${site ?? 'none'}, which the user hasn't allowed you to use yet. Opening or reading it asks them.`,
      state && `state: ${stateSaid(state)}`,
      state && `control: ${state.control === 'user' ? `the user. ${USER_HAS_CONTROL}` : 'you'}`,
      size && `size: ${size.width} x ${size.height}`,
      state?.alert && this.alertBlocks(session),
      servers.length > 0 ? `This Session's Servers:\n${servers.slice(0, MAX_LISTED_SERVERS).map(serverSaid).join('\n')}` : "This Session has no Server running that Loom knows of.",
    );
  }

  private async open(session: Session, args: Args, until: number): Promise<ToolAnswer> {
    const { browser } = this.options;
    const asked = typeof args.address === 'number' ? String(args.address) : args.address;
    if (typeof asked !== 'string') throw new Refusal('Give the address to open, such as http://localhost:3000, or a port, such as 3000.');
    const address = addressOf(asked);
    this.checkControl(session);
    this.checkNoAlert(session);
    await this.askFor(session, siteOf(address)!, until);
    this.checkControl(session);
    this.checkNoAlert(session);
    if (!this.closedPanel.has(session.id)) await this.options.showPanel(session.id);
    const opened = new AbortController();
    const opening = browser.open(session.id, address, 'agent');
    const alerted = browser.until(session.id, (state) => !!state?.alert, opened.signal);
    const loaded = await this.loaded(session, until, Promise.race([opening, alerted])).finally(() => opened.abort());
    if (browser.stateOf(session.id)?.control === 'user') throw new Refusal(TAKEN);
    const page = browser.pageOf(session.id);
    if (page?.stoppedAt !== undefined) throw new Refusal(`This address leads to ${siteSaid(page.stoppedAt)}, which the user hasn't allowed you to use, so Loom didn't go there. Don't try another way: tell the user, or carry on with other work.`);
    const state = this.stateOf(session);
    this.checkProblem(state);
    if (page?.site !== undefined) this.checkStillAllowed(session, page);
    const errors = this.errorsOf(session, page);
    const alert = page && state.alert;
    return said(
      alert ? 'The page opened an alert, which holds it until it is answered.' : loaded ? 'The page is open. Read it with browser_snapshot.' : `The page is still loading after ${LOAD_WAIT_MS / 1000} seconds. Read what it shows so far with browser_snapshot.`,
      this.closedPanel.has(session.id) && "The user closed the Browser Panel during this run, so it stays closed and the page runs out of their sight. Don't tell them to look at it.",
      pageSaid(page?.view.address() || state.url, state.title, alert && this.alertSaid(session, page, alert), ...errors.lines),
      ...errors.byLoom,
      alert && this.alertBlocks(session),
    );
  }

  private async snapshot(surelyMain: boolean, session: Session, args: Args, until: number): Promise<ToolAnswer> {
    const page = await this.allowedPage(session, until);
    const lines = await this.treeOf(session);
    const { image, withheld } = args.image === true ? await this.screenshotOf(page) : {};
    const state = this.stateOf(session);
    this.checkStillAllowed(session, page);
    const errors = this.errorsOf(session, page);
    const answer = said(
      state.loading && 'The page is still loading.',
      pageSaid(page.view.address(), state.title, ...errors.lines, 'page:', treeSaid(lines)),
      ...errors.byLoom,
      image && IMAGE_IS_CONTENT,
      withheld,
    );
    if (image) {
      const kept = await this.options.keepScreenshot(session.id, image);
      this.screenshots.set(session.id, [...(this.screenshots.get(session.id) ?? []), { image: kept, mark: markOf(answer.text), surelyMain }]);
    }
    return {
      ...answer,
      ...(image && { image: { mimeType: 'image/png', data: Buffer.from(image).toString('base64') } }),
    };
  }

  private async screenshotOf(page: OpenPage): Promise<{ image?: Uint8Array; withheld?: string }> {
    try {
      return { image: await page.view.screenshot() };
    } catch (error) {
      if (error instanceof PageMoved) throw error;
      return { withheld: `Loom withheld the screenshot: ${(error as Error).message}. Loom gives one only when it is sure that frames of sites the user hasn't allowed are hidden in it.` };
    }
  }

  private async act(session: Session, args: Args, until: number): Promise<ToolAnswer> {
    const { browser } = this.options;
    this.checkControl(session);
    const page = await this.allowedPage(session, until);
    this.checkControl(session);
    const url = page.view.address();
    const refs = browser.refsOf(session.id);
    const action = actionOf(args, (ref) => {
      const node = refs.find(ref);
      if (node === undefined) throw new Refusal(goneSaid(ref));
      return node;
    });
    try {
      await this.during(session, page, until, (signal) => page.view.act(action, signal));
    } catch (error) {
      if (error instanceof ElementGone) throw new Refusal(goneSaid(String(args.ref)));
      if (error instanceof NoSuchOption) return { ...said('The list has no such option. Its options:', pageContent(error.options.map((option) => `- ${option}`).join('\n'))), isError: true };
      if (error instanceof PageLate) throw new Refusal("The page didn't answer in time. The action may have worked: read the page with browser_snapshot before you try it again.");
      throw error;
    }
    return said(...this.changedSince(url, session, page));
  }

  private async during<T>(session: Session, page: OpenPage, until: number, work: (signal: AbortSignal) => Promise<T>): Promise<{ done: T } | undefined> {
    const acting = (page.acting = new AbortController());
    const interrupted = new Promise<Interruption>((stop) => acting.signal.addEventListener('abort', () => stop(acting.signal.reason as Interruption)));
    let result: { done: T } | undefined;
    const worked = work(acting.signal).then(async (done) => {
      result = { done };
      await this.loaded(session, until, this.options.browser.until(session.id, (state) => !state?.loading));
    });
    worked.catch(() => undefined);
    try {
      const interruption = await Promise.race([worked, interrupted]);
      if (interruption === 'taken') throw new Refusal(TAKEN);
      if (interruption === 'stopped') throw new Refusal(STOPPED);
    } finally {
      if (page.acting === acting) page.acting = undefined;
    }
    this.checkProblem(this.stateOf(session));
    this.checkStillAllowed(session, page);
    return result;
  }

  private changedSince(url: string, session: Session, page: OpenPage): Line[] {
    const { title, alert, loading } = this.stateOf(session);
    const now = page.view.address();
    const errors = this.errorsOf(session, page);
    const changes = [now !== url && `address: ${now}`, now !== url && title && `title: ${title}`, alert && this.alertSaid(session, page, alert), ...errors.lines].filter((line): line is string => !!line);
    return [
      changes.length ? 'Done. What changed:' : "Done. The address didn't change, and the page logged no new error.",
      changes.length > 0 && pageContent(changes.join('\n')),
      ...errors.byLoom,
      loading && 'The page is still loading.',
      alert && this.alertBlocks(session),
    ];
  }

  private async evaluate(session: Session, args: Args, until: number): Promise<ToolAnswer> {
    const { script } = args;
    if (typeof script !== 'string' || !script.trim()) throw new WrongArguments('Give the script to run, such as document.title.');
    this.checkControl(session);
    const page = await this.allowedPage(session, until);
    this.checkControl(session);
    const url = page.view.address();
    let ran: { done: Evaluated } | undefined;
    try {
      ran = await this.during(session, page, until, (signal) => page.view.evaluate(script, signal));
    } catch (error) {
      if (error instanceof PageBusy) throw new Refusal("The page was too busy to start the script, so Loom didn't run it. Try again.");
      if (error instanceof PageLate) throw new Refusal("The script didn't end in time. It may have done part of its work, or still be waiting: read the page before you run it again.");
      throw error;
    }
    const changes = this.changedSince(url, session, page);
    if (!ran) return said("The page opened an alert before the script ended, so its value is lost. If the script had started, it goes on once the alert is answered.", ...changes);
    const thrown = 'thrown' in ran.done;
    const value = 'thrown' in ran.done ? ran.done.thrown : ran.done.value;
    return { ...said(thrown ? 'The script failed:' : 'The script returned:', pageContent(valueSaid(value)), ...changes), isError: thrown };
  }

  private async resize(session: Session, args: Args, until: number): Promise<ToolAnswer> {
    const size = sizeOf(args);
    this.checkControl(session);
    const page = await this.allowedPage(session, until);
    this.checkControl(session);
    await this.options.browser.resize(session.id, size);
    const { width, height } = page.view.size();
    return said(size ? `The page is now ${width} x ${height}. It stays so until you fill the Panel again, or the user changes it.` : `The page fills the Browser Panel again: ${width} x ${height}.`);
  }

  private async dialog(session: Session, args: Args, until: number): Promise<ToolAnswer> {
    const { accept, text } = args;
    if (typeof accept !== 'boolean') throw new WrongArguments('Say with accept whether to accept the alert or dismiss it.');
    this.checkControl(session);
    const page = this.pageShown(session);
    if (page.site === undefined || !this.stateOf(session).alert) throw new Refusal(NO_ALERT);
    await this.askFor(session, page.site, until);
    this.checkControl(session);
    this.checkStillAllowed(session, page);
    const { alert } = this.stateOf(session);
    if (!alert) throw new Refusal(NO_ALERT);
    if (!this.mayReadAlert(session, alert)) throw new Refusal(`This alert comes from a frame of ${siteSaid(alert.site)}, which the user hasn't allowed you to use, so only they can answer it. Tell them.`);
    if (page.toldAlert !== alert) throw new Refusal(linesSaid("Loom answered nothing: you haven't read this alert yet. Call browser_dialog again to answer it.", pageContent(this.alertSaid(session, page, alert))));
    if (text !== undefined && (typeof text !== 'string' || alert.kind !== 'prompt')) throw new WrongArguments('Only a prompt takes a text.');
    const url = page.view.address();
    await this.during(session, page, until, () => page.view.answer({ accept, ...(accept && alert.kind === 'prompt' && { text: text ?? alert.preset ?? '' }) }));
    return said(...this.changedSince(url, session, page));
  }

  private mayReadAlert(session: Session, { site }: PageAlert): boolean {
    return site === undefined || this.options.sites.may(session.id, site);
  }

  private alertSaid(session: Session, page: OpenPage, alert: PageAlert): string {
    if (!this.mayReadAlert(session, alert)) return `${alert.kind}: (from a frame of a site the user hasn't allowed)`;
    page.toldAlert = alert;
    return `${alert.kind}: ${alert.text}${alert.preset ? `\nanswer it holds: ${alert.preset}` : ''}`;
  }

  private alertBlocks(session: Session): string {
    return this.options.browser.stateOf(session.id)?.control === 'user' ? ALERT_FOR_USER : ALERT;
  }

  private async waitFor(session: Session, args: Args, callEnds: number): Promise<ToolAnswer> {
    const { clock } = this.options;
    const text = typeof args.text === 'string' ? args.text.trim() : '';
    const element = typeof args.element === 'string' ? args.element.trim() : '';
    const address = typeof args.address === 'string' ? args.address.trim() : '';
    if ([text, element, address].filter(Boolean).length !== 1) throw new Refusal('Give one thing to wait for: a text, an element or an address.');
    const seconds = typeof args.seconds === 'number' && args.seconds > 0 ? Math.min(args.seconds, MAX_WAIT_S) : WAIT_S;
    const until = clock.now() + seconds * 1000;
    const there = async () => {
      if (this.readyPage(session).site === undefined) return undefined;
      const page = await this.allowedPage(session, callEnds);
      if (address) return page.view.address().includes(address);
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
    this.checkStillAllowed(session, page);
    const { sites } = this.options;
    if (!frames[0] || !sites.may(session.id, siteOf(frames[0].url))) throw new PageMoved('the page changed while Loom read it: read it again');
    return linesOf(frames.filter(({ url }) => sites.may(session.id, siteOf(url))), (node) => refs.refOf(node));
  }

  private async allowedPage(session: Session, until: number): Promise<OpenPage> {
    const { site } = this.readyPage(session);
    if (site === undefined) throw new Refusal('The page shows nothing yet. Wait for it with browser_wait_for, or open an address with browser_open.');
    await this.askFor(session, site, until);
    const page = this.readyPage(session);
    this.checkStillAllowed(session, page);
    return page;
  }

  private readyPage(session: Session): OpenPage {
    const page = this.pageShown(session);
    this.checkNoAlert(session);
    return page;
  }

  private pageShown(session: Session): OpenPage {
    this.checkProblem(this.stateOf(session));
    const page = this.options.browser.pageOf(session.id);
    if (!page) throw new Refusal(NO_PAGE);
    return page;
  }

  private checkNoAlert(session: Session): void {
    const { browser, sites } = this.options;
    const [page, alert] = [browser.pageOf(session.id), browser.stateOf(session.id)?.alert];
    if (!page || !alert) return;
    throw new Refusal(linesSaid(this.alertBlocks(session), sites.may(session.id, page.site) && pageContent(this.alertSaid(session, page, alert))));
  }

  private checkControl(session: Session): void {
    if (this.options.browser.stateOf(session.id)?.control === 'user') throw new Refusal(USER_HAS_CONTROL);
  }

  private checkStillAllowed(session: Session, { site }: OpenPage): void {
    if (this.options.sites.may(session.id, site)) return;
    throw new Refusal(`The page is now on ${siteSaid(site)}, which the user hasn't allowed you to use. Reading it with browser_snapshot asks them.`);
  }

  private async askFor(session: Session, site: string, until: number): Promise<void> {
    const { sites, browser } = this.options;
    if (sites.may(session.id, site)) return;
    const doing = browser.stateOf(session.id)?.acting;
    browser.shows(session.id, undefined);
    const answer = await this.answered(site, sites.ask(session.id, site), until);
    browser.shows(session.id, doing);
    if (answer.decision === 'deny') throw new Refusal(`The user refused to let you use ${site}. Don't try to reach it another way in this turn.${answer.message ? ` They said: ${answer.message}` : ''}`);
    if (answer.decision === 'unasked') throw new Refusal(`You need the user's go-ahead to use ${site}, and they can't be asked now. Tell them in your answer.`);
  }

  private async answered(site: string, asked: Promise<SiteAnswer>, until: number): Promise<SiteAnswer> {
    let answer: SiteAnswer | undefined;
    const work = asked.then((given) => void (answer = given));
    await this.within(Math.max(0, until - this.options.clock.now()), work);
    if (answer) return answer;
    throw new Refusal(`The user hasn't answered yet whether you may use ${site}. The request stays open: carry on with other work, or call again to wait for their answer.`);
  }

  private async loaded(session: Session, until: number, work: Promise<void>): Promise<boolean> {
    for (;;) {
      if (await this.within(LOAD_WAIT_MS, work)) return true;
      const asking = this.options.sites.asking(session.id);
      if (!asking) return false;
      await this.answered(asking.site, asking.answer, until);
    }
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

  private errorsOf(session: Session, page: OpenPage | undefined): { lines: string[]; byLoom: string[] } {
    const { lines, byLoom: all, missing } = page?.errors.read((site) => site === undefined || this.options.sites.may(session.id, site)) ?? { lines: [], byLoom: [], missing: false };
    const byLoom = all.length > MAX_LOOM_LINES ? [...all.slice(0, MAX_LOOM_LINES), `Loom did so ${all.length - MAX_LOOM_LINES} more times.`] : all;
    if (!lines.length && !missing) return { lines: [], byLoom };
    const said = ['errors and failed requests since the last read:', ...lines.map((line) => `- ${line.replaceAll('\n', '\n  ')}`), ...(missing ? ['- (the page had more of them than Loom keeps: some are missing)'] : [])];
    return { lines: said, byLoom };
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

const STOPPED = 'The user stopped this turn, so Loom did nothing more in the page.';

const TAKEN = `The user took control of the page while you were using it, so this may be half done. ${USER_HAS_CONTROL}`;

const goneSaid = (ref: string) => `The element ${ref} is gone, or the page has changed since you read it. Read the page again with browser_snapshot for new references.`;

const ALERT = 'An alert of the page is open and blocks it. Answer it with browser_dialog. The user can answer it too, in the Browser Panel.';

const ALERT_FOR_USER = 'An alert of the page is open and blocks it. The user has control of the page, so they answer it: end your turn, or carry on with other work.';

function stateSaid({ loading, problem }: BrowserPage): string {
  if (problem?.kind === 'crashed') return 'crashed';
  if (problem?.kind === 'closed') return 'closed by itself';
  if (problem?.kind === 'unreachable') return `can't be reached (${problem.why})`;
  return loading ? 'loading' : 'loaded';
}

function serverSaid({ name, ports }: Server): string {
  return `- ${name}: ${ports.length ? ports.map((port) => `http://localhost:${port}`).join(', ') : 'no port'}`;
}

function valueSaid(value: string): string {
  const bytes = Buffer.from(value);
  if (bytes.length <= MAX_VALUE) return value;
  return `${new TextDecoder().decode(bytes.subarray(0, MAX_VALUE), { stream: true })}\n(cut after 64 KB of ${Math.ceil(bytes.length / 1024)}: return only the parts you need)`;
}

function treeSaid(lines: string[]): string {
  if (!lines.length) return '- (the page is empty)';
  let size = 0;
  const kept = lines.findIndex((line) => (size += line.length + 1) > MAX_TREE);
  if (kept < 0) return lines.join('\n');
  return `${lines.slice(0, kept).join('\n')}\n- (${lines.length - kept} more lines are left out: the page is too long)`;
}
