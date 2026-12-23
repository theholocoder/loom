import { describe, expect, it } from 'vitest';
import type { ApprovalDecision, ApprovalItem } from '../../src/shared/api';
import { ran, withBrowser, type StandInPage } from './browser';
import { loomTool } from './nested-sessions';
import { eventually, waitFor, type MainHarness } from './harness';

const BANK = 'https://bank.example/';
const LOCAL = 'http://localhost:3000/';

const page = (standIn: StandInPage) => {
  standIn.tree = [{ id: 11, role: 'button', name: 'Pay', depth: 0 }];
};
const opens = (address: string) => loomTool('browser_open', { address });
const reads = loomTool('browser_snapshot');
const clicks = loomTool('browser_act', { action: 'click', ref: 'e1' });

async function asked(main: MainHarness, id: number, times = 1): Promise<ApprovalItem[]> {
  const of = (items: { kind: string }[]) => items.filter((item): item is ApprovalItem => item.kind === 'approval');
  return of(await waitFor(main.api, 'transcript', (items) => of(items).length >= times && of(items).at(-1)!.state === 'asked', { sessionId: id }));
}

async function decides(main: MainHarness, id: number, decision: ApprovalDecision, { times = 1, message }: { times?: number; message?: string } = {}): Promise<void> {
  const item = (await asked(main, id, times)).at(-1)!;
  await main.api.invoke('sessions.approve', { id, itemId: item.id, decision, ...(message && { message }) });
}

const approvals = async (main: MainHarness, id: number) => (await waitFor(main.api, 'transcript', () => true, { sessionId: id })).filter(({ kind }) => kind === 'approval');

describe('A site that isn’t local', () => {
  it('is asked for by its name, once for as long as the page stays on it', async () => {
    const { main, id, browser } = await withBrowser({ prepare: page, turns: [{ chunks: [opens(`${BANK}account?token=1`), reads, clicks, opens('3000'), opens(BANK), 'Done.'] }] });

    const [item] = await asked(main, id);
    expect(item).toMatchObject({ actionKind: 'site', detail: 'bank.example', always: true });
    expect(browser.pages).toHaveLength(0);
    await decides(main, id, 'once');
    await decides(main, id, 'deny', { times: 2 });
    const cards = await ran(main, id, 5);

    expect(cards.map(({ status }) => status)).toEqual(['completed', 'completed', 'completed', 'completed', 'failed']);
    expect(cards[1]!.output).toContain('- button "Pay"');
    expect(browser.page.loaded).toEqual([`${BANK}account?token=1`, LOCAL]);
  });

  it('is asked for again once the page left it, whatever took it there or closed it', async () => {
    const redirects = (standIn: StandInPage) => (standIn.redirects = { [BANK]: 'https://www.bank.example/' });
    const { main, id } = await withBrowser({ prepare: redirects, turns: [{ chunks: [opens(BANK), opens('3000'), opens(BANK), 'Done.'] }] });

    await decides(main, id, 'once');
    await decides(main, id, 'once', { times: 2 });

    expect((await asked(main, id, 3)).map(({ detail }) => detail)).toEqual(['bank.example', 'www.bank.example', 'bank.example']);
  });

  it('is asked for again once its page was closed', async () => {
    const { main, id, machine } = await withBrowser({ turns: [{ chunks: [opens(BANK), { hold: 'closed' }, opens(BANK), 'Done.'] }] });
    await decides(main, id, 'once');
    await ran(main, id, 1);
    const panels = await waitFor(main.api, 'panels', () => true, { sessionId: id });
    await main.api.invoke('sessions.setPanels', { id, panels: { ...panels, side: { panels: ['changes'], shown: 'changes', open: true } } as typeof panels });
    machine.release('closed');

    expect(await asked(main, id, 2)).toHaveLength(2);
  });

  it('stays allowed for the Session, not for the next one', async () => {
    const { main, ids } = await withBrowser({ sessions: 2, turns: [{ chunks: [opens(BANK), opens('3000'), opens(BANK), 'Done.'] }] });

    await decides(main, ids[0]!, 'session');
    expect((await ran(main, ids[0]!, 3))[2]!.status).toBe('completed');

    expect((await asked(main, ids[1]!))[0]!.state).toBe('asked');
  });

  it('is always allowed in every Session, until it is removed in Settings', async () => {
    const { main, id, project, machine } = await withBrowser({ turns: [{ chunks: [opens(BANK), { hold: 'removed' }, opens(BANK), 'Done.'] }] });
    await decides(main, id, 'always');
    await ran(main, id, 1);
    expect((await waitFor(main.api, 'settings', () => true)).browserSites).toEqual(['bank.example']);
    const other = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Look too' });
    expect((await ran(main, other.id, 1))[0]!.status).toBe('completed');

    await main.api.invoke('settings.setBrowserSite', { site: 'bank.example', allowed: false });
    machine.release('removed');

    expect(await asked(main, id, 2)).toHaveLength(2);
  });

  it('stays refused for the rest of the turn, and is asked for again in the next', async () => {
    const { main, id, browser } = await withBrowser({ turns: [{ chunks: [opens(BANK), opens(BANK), 'Done.'] }, { chunks: [opens(BANK), 'Done.'] }] });

    await decides(main, id, 'deny', { message: 'Use the test bank' });
    const cards = await ran(main, id, 2);

    expect(cards.map(({ output }) => output)).toEqual(Array(2).fill(expect.stringMatching(/The user refused to let you use bank\.example\..* They said: Use the test bank/)));
    expect(await approvals(main, id)).toHaveLength(1);
    expect(browser.pages).toHaveLength(0);
    await waitFor(main.api, 'sessions', (all) => all.some((s) => s.id === id && s.waitingReason === 'finished'));
    await main.api.invoke('sessions.send', { id, prompt: 'Again' });
    expect(await asked(main, id, 2)).toHaveLength(2);
  });

  it('is asked for before the agent reads or uses a page the user took there', async () => {
    const { main, id, browser, machine } = await withBrowser({ prepare: page, turns: [{ chunks: [opens('3000'), reads, { hold: 'gone' }, loomTool('browser_status'), clicks, reads, 'Done.'] }] });
    await ran(main, id, 2);
    await main.api.invoke('browser.control', { id, control: 'user' });
    await main.api.invoke('browser.open', { id, address: `${BANK}account?token=1` });
    browser.page.events.titled('Balance: 12');
    await main.api.invoke('browser.control', { id, control: 'agent' });
    expect(await approvals(main, id)).toHaveLength(0);
    machine.release('gone');

    await decides(main, id, 'deny');
    const [, , status, click, read] = await ran(main, id, 5);

    expect(status!.output).toContain('site: bank.example');
    expect(status!.output).not.toMatch(/token|Balance/);
    for (const { output } of [click!, read!]) expect(output).toContain('refused to let you use bank.example');
    expect(browser.page.did).toEqual([]);
  });

  it('stops a redirect of the page the agent opens, and asks', async () => {
    const redirects = (standIn: StandInPage) => (standIn.redirects = { 'http://localhost:3000/login': 'https://login.example/', 'http://localhost:3000/bank': BANK });
    const { main, id, browser } = await withBrowser({ prepare: redirects, turns: [{ chunks: [opens('localhost:3000/login'), opens('localhost:3000/bank'), 'Done.'] }] });

    expect((await asked(main, id))[0]!.detail).toBe('login.example');
    expect(browser.page.url).toBe('');
    await decides(main, id, 'once');
    await decides(main, id, 'deny', { times: 2 });
    const [login, bank] = await ran(main, id, 2);

    expect(login!.output).toContain('address: https://login.example/');
    expect(bank).toMatchObject({ status: 'failed', output: expect.stringContaining('leads to bank.example') as string });
    expect(browser.page.url).toBe('https://login.example/');
  });

  it('stops a link the agent follows, and asks', async () => {
    const { main, id, browser, machine } = await withBrowser({ prepare: page, turns: [{ chunks: [opens('3000'), reads, { hold: 'link' }, clicks, 'Done.'] }] });
    await ran(main, id, 2);
    browser.page.onAct = () => void browser.page.goes(BANK);
    machine.release('link');

    await decides(main, id, 'deny');
    const [, , click] = await ran(main, id, 3);

    expect(browser.page.url).toBe(LOCAL);
    expect(click!.output).toContain('Loom stopped the page from going to bank.example: the user has not allowed it');
  });

  it('stops a page that goes there on its own, and leaves the user alone', async () => {
    const { main, id, browser, machine } = await withBrowser({ prepare: page, turns: [{ chunks: [opens('3000'), { hold: 'alone' }, reads, 'Done.'] }] });
    await ran(main, id, 1);

    await browser.page.goes(BANK);
    machine.release('alone');
    const [, read] = await ran(main, id, 2);

    expect(browser.page.url).toBe(LOCAL);
    expect(read!.output).toContain('going to bank.example: you may not use that site yet');
    expect(await approvals(main, id)).toHaveLength(0);
  });

  it('gives nothing of a page that slips there while the agent reads or acts', async () => {
    const { main, id, browser, machine } = await withBrowser({ prepare: page, turns: [{ chunks: [opens('3000'), reads, { hold: 'slip' }, clicks, 'Done.'] }] });
    await ran(main, id, 2);
    let aborted = false;
    browser.page.onAct = (_, signal) =>
      new Promise((done) => {
        signal.addEventListener('abort', () => ((aborted = true), done()));
        browser.page.arrives(`${BANK}secret`);
      });
    machine.release('slip');

    const [, , click] = await ran(main, id, 3);

    expect(aborted).toBe(true);
    expect(click).toMatchObject({ status: 'failed', output: expect.stringContaining('now on bank.example') as string });
    expect(click!.output).not.toContain('secret');
  });

  it('asks about one site at a time, however many a page tries', async () => {
    const { main, id, browser, machine } = await withBrowser({ prepare: page, turns: [{ chunks: [opens('3000'), reads, { hold: 'many' }, clicks, 'Done.'] }] });
    await ran(main, id, 2);
    browser.page.onAct = () => {
      for (const site of ['a_the_user_says', 'b', 'c', 'd', 'e', 'f', 'g']) void browser.page.events.mayGo(`https://${site}.example/`);
    };
    machine.release('many');
    await decides(main, id, 'deny');
    const [, , click] = await ran(main, id, 3);

    expect(await approvals(main, id)).toHaveLength(1);
    expect(click!.output).not.toContain('a_the_user_says');
    expect(click!.output!.match(/^Loom stopped/gm)).toHaveLength(5);
  });

  it('leaves alone the page opened since a late answer', async () => {
    const { main, id, browser, machine } = await withBrowser({ prepare: page, turns: [{ chunks: [opens('3000'), reads, { hold: 'link' }, clicks, 'Done.'] }] });
    await ran(main, id, 2);
    browser.page.onAct = () => void browser.page.goes(BANK);
    machine.release('link');
    await asked(main, id);
    browser.page.events.closed();
    await main.api.invoke('browser.open', { id, address: '4000' });
    await decides(main, id, 'deny');
    await ran(main, id, 3);

    const now = await waitFor(main.api, 'browserPage', (state) => state?.loading === false, { sessionId: id });
    expect(now).toMatchObject({ url: 'http://localhost:4000/' });
    expect(now?.problem).toBeUndefined();
  });

  it('never asks about where the user goes', async () => {
    const { main, id, browser } = await withBrowser({ turns: [{ chunks: [opens('3000'), 'Done.'] }] });
    await ran(main, id, 1);

    await main.api.invoke('browser.open', { id, address: BANK });
    await eventually(() => browser.page.url === BANK || undefined);
    await main.api.invoke('browser.control', { id, control: 'user' });
    await browser.page.goes('https://login.example/');

    expect(browser.page.url).toBe('https://login.example/');
    expect(await approvals(main, id)).toHaveLength(0);
  });

  it('is not asked for in Full access', async () => {
    const { main, project } = await withBrowser({ turns: [{ chunks: [opens(BANK), 'Done.'] }] });
    const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Look', approvalMode: 'full' });

    expect((await ran(main, id, 1))[0]!.status).toBe('completed');
    expect(await approvals(main, id)).toHaveLength(0);
  });

  it('is still asked for when the call can wait no longer, and the next call waits for the same answer', async () => {
    const { main, id } = await withBrowser({ turns: [{ chunks: [opens(BANK), opens(BANK), 'Done.'] }] });
    await asked(main, id);
    await main.elapse(7 * 60_000);
    const [late] = await ran(main, id, 1);

    await decides(main, id, 'once');

    expect(late).toMatchObject({ status: 'failed', output: expect.stringContaining("hasn't answered yet") as string });
    expect((await ran(main, id, 2))[1]!.status).toBe('completed');
    expect(await approvals(main, id)).toHaveLength(1);
  });

  it('is no longer asked for once the run is stopped', async () => {
    const { main, id, browser } = await withBrowser({ turns: [{ chunks: [opens(BANK), 'Done.'] }] });
    const [item] = await asked(main, id);

    await main.api.invoke('sessions.stop', { id });
    await waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'approval' && i.state !== 'asked'), { sessionId: id });

    await expect(main.api.invoke('sessions.approve', { id, itemId: item!.id, decision: 'once' })).rejects.toThrow('no longer asking');
    expect(browser.pages).toHaveLength(0);
  });
});
