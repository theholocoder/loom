import { describe, expect, it } from 'vitest';
import { PageMoved } from '../../src/main/browser/page-tree';
import { PageBusy, PageLate } from '../../src/main/browser/time-limit';
import { eventually, waitFor } from './harness';
import { pageOf, ran, withBrowser, type StandInPage } from './browser';
import { loomTool } from './nested-sessions';

const opens = loomTool('browser_open', { address: '3000' });
const runs = (script = 'document.title') => loomTool('browser_evaluate', { script });
const answers = (accept: boolean, text?: string) => loomTool('browser_dialog', { accept, ...(text !== undefined && { text }) });
const PHONE = { width: 390, height: 844 };

describe('browser_evaluate', () => {
  it('returns the value as the page’s content, or what the script threw', async () => {
    const { main, id, browser, machine } = await withBrowser({ turns: [{ chunks: [opens, { hold: 'run' }, runs(), runs('cart.add()')] }] });
    await ran(main, id, 1);
    browser.page.onEvaluate = (script) => (script === 'document.title' ? { value: 'Shop' } : { thrown: 'ReferenceError: cart is not defined' });
    machine.release('run');

    const [, value, thrown] = await ran(main, id, 3);

    expect(value).toMatchObject({ status: 'completed', subject: 'Run JavaScript in the page', output: expect.stringMatching(/^The script returned:\n<page-content id="\w{16}">\nShop\n<\/page-content/) as string });
    expect(thrown).toMatchObject({ status: 'failed', output: expect.stringContaining('ReferenceError: cart is not defined') as string });
    expect(browser.page.ranScripts).toEqual(['document.title', 'cart.add()']);
  });

  it('gives at most 64 KB, and says what it cut', async () => {
    const { main, id } = await withBrowser({ prepare: (page) => (page.onEvaluate = () => ({ value: 'é'.repeat(50_000) })), turns: [{ chunks: [opens, runs()] }] });

    const { output } = (await ran(main, id, 2))[1]!;

    expect(output!.match(/é/g)).toHaveLength(32 * 1024);
    expect(output).toContain('cut after 64 KB of 98');
  });

  it.each([
    [new PageLate('late'), "The script didn't end in time."],
    [new PageBusy('busy'), "so Loom didn't run it"],
    [new PageMoved('the page changed before the script ended, so its value is lost'), 'the page changed before the script ended'],
  ])('says plainly why it has no value: %s', async (failure, why) => {
    const { main, id } = await withBrowser({ prepare: (page) => (page.onEvaluate = () => Promise.reject(failure)), turns: [{ chunks: [opens, runs()] }] });

    expect((await ran(main, id, 2))[1]).toMatchObject({ status: 'failed', output: expect.stringContaining(why) as string });
  });

  it('says that the alert the script opened holds it, and that its value is lost', async () => {
    const { main, id, browser, machine } = await withBrowser({ turns: [{ chunks: [opens, { hold: 'run' }, runs('confirm("Sure?")')] }] });
    await ran(main, id, 1);
    browser.page.onEvaluate = () => {
      browser.page.events.alert({ kind: 'confirm', text: 'Sure?' });
      return new Promise(() => {});
    };
    machine.release('run');

    const { output } = (await ran(main, id, 2))[1]!;

    expect(output).toContain('The page opened an alert before the script ended');
    expect(output).toContain('confirm: Sure?');
  });

  it('is refused while the user has control, and keeps the value from the agent when they take it meanwhile', async () => {
    const { main, id, browser, machine } = await withBrowser({ turns: [{ chunks: [opens, { hold: 'run' }, runs(), runs()] }] });
    await ran(main, id, 1);
    let finish = () => {};
    browser.page.onEvaluate = () => new Promise((done) => (finish = () => done({ value: 'SECRET' })));
    machine.release('run');
    await eventually(() => browser.page.ranScripts[0]);

    await main.api.invoke('browser.control', { id, control: 'user' });
    finish();
    const [, taken, refused] = await ran(main, id, 3);

    for (const card of [taken, refused]) expect(card).toMatchObject({ status: 'failed', output: expect.stringContaining('The user') as string });
    expect(taken!.output).not.toContain('SECRET');
    expect(browser.page.ranScripts).toHaveLength(1);
  });

  it('asks before it runs on a site not allowed, and drops the value of a page that moved to one', async () => {
    const { main, id, browser, machine } = await withBrowser({ turns: [{ chunks: [opens, { hold: 'moves' }, runs(), { hold: 'there' }, runs()] }] });
    await ran(main, id, 1);
    browser.page.onEvaluate = () => {
      browser.page.arrives('https://bank.test/');
      return { value: 'SECRET' };
    };
    machine.release('moves');
    const moved = (await ran(main, id, 2))[1]!;
    machine.release('there');
    const items = await waitFor(main.api, 'transcript', (all) => all.some((item) => item.kind === 'approval'), { sessionId: id });
    await main.api.invoke('sessions.approve', { id, itemId: items.find((item) => item.kind === 'approval')!.id, decision: 'deny' });
    const refused = (await ran(main, id, 3))[2]!;

    expect(moved).toMatchObject({ status: 'failed', output: expect.stringContaining('The page is now on bank.test') as string });
    expect(moved.output).not.toContain('SECRET');
    expect(refused.output).toContain('The user refused to let you use bank.test');
    expect(browser.page.ranScripts).toHaveLength(1);
  });
});

describe('browser_resize', () => {
  it('sets the page’s size, kept when it is opened again, until it fills the Panel', async () => {
    const { main, id, browser, machine } = await withBrowser({ turns: [{ chunks: [opens, loomTool('browser_resize', PHONE), loomTool('browser_status'), { hold: 'again' }, opens, { hold: 'fill' }, loomTool('browser_resize', { fill: true }), loomTool('browser_resize', { width: 5, height: 5 }), loomTool('browser_resize')] }] });
    const [, resized, status] = await ran(main, id, 3);

    expect(resized).toMatchObject({ subject: 'Resize the page to 390 × 844', output: expect.stringContaining('The page is now 390 x 844') as string });
    expect(status!.output).toContain('size: 390 x 844');
    expect((await pageOf(main, id))?.size).toEqual(PHONE);

    browser.page.events.closed();
    machine.release('again');
    await ran(main, id, 4);
    expect(browser.pages).toHaveLength(2);
    expect(browser.page.sized).toEqual(PHONE);

    machine.release('fill');
    const [filled, small, nothing] = (await ran(main, id, 7)).slice(4);
    expect(filled!.output).toContain('fills the Browser Panel again');
    expect(browser.page.sized).toBeUndefined();
    expect((await pageOf(main, id))?.size).toBeUndefined();
    for (const refused of [small, nothing]) expect(refused).toMatchObject({ status: 'failed', output: expect.stringContaining('Give a width and a height') as string });
  });

  it('shares the size with the user, who can change it whoever has control', async () => {
    const { main, id, browser, machine } = await withBrowser({ turns: [{ chunks: [opens, loomTool('browser_resize', PHONE), { hold: 'desktop' }, loomTool('browser_status')] }] });
    await ran(main, id, 2);
    const desktop = { width: 1280, height: 800 };

    await main.api.invoke('browser.resize', { id, size: desktop });
    machine.release('desktop');
    expect((await ran(main, id, 3))[2]!.output).toContain('size: 1280 x 800');
    expect((await pageOf(main, id))?.size).toEqual(desktop);
    await main.api.invoke('browser.control', { id, control: 'user' });
    await main.api.invoke('browser.resize', { id });

    expect(browser.page.sized).toBeUndefined();
    expect((await pageOf(main, id))?.size).toBeUndefined();
  });
});

describe('browser_dialog', () => {
  it('is offered as soon as an alert holds up the page being opened', async () => {
    const prepare = (page: StandInPage) => {
      page.onAnswer = () => page.events.loading(false);
      page.load = async (url) => {
        page.events.navigated(url, { sameDocument: false });
        page.events.alert({ kind: 'alert', text: 'Welcome' });
        await new Promise(() => {});
      };
    };
    const { main, id, browser } = await withBrowser({ prepare, turns: [{ chunks: [opens, answers(true)] }] });

    const [opened, answered] = await ran(main, id, 2);

    expect(opened).toMatchObject({ status: 'completed', output: expect.stringMatching(/^The page opened an alert[^]*alert: Welcome[^]*Answer it with browser_dialog/) as string });
    expect(answered!.status).toBe('completed');
    expect(browser.page.answers).toEqual([{ accept: true }]);
  });

  it('answers the alert the agent read, with a text for a prompt', async () => {
    const { main, id, browser, machine } = await withBrowser({ turns: [{ chunks: [opens, { hold: 'asks' }, loomTool('browser_status'), answers(true, 'Grace'), answers(true, 'Ada'), answers(true)] }] });
    await ran(main, id, 1);
    browser.page.onAnswer = () => {
      browser.page.onAnswer = () => {};
      browser.page.events.alert({ kind: 'prompt', text: 'And hers?', preset: 'Ada' });
    };
    browser.page.events.alert({ kind: 'prompt', text: 'Your name?' });
    expect((await pageOf(main, id))?.alert).toEqual({ id: expect.any(Number) as number, kind: 'prompt', text: 'Your name?' });
    machine.release('asks');

    const [, status, first, second, none] = await ran(main, id, 5);

    expect(status!.output).toContain('prompt: Your name?');
    expect(status!.output).toContain('Answer it with browser_dialog');
    expect(first).toMatchObject({ status: 'completed', subject: 'Accept the page’s alert', output: expect.stringContaining('prompt: And hers?\nanswer it holds: Ada') as string });
    expect(second!.output).toContain("Done. The address didn't change");
    expect(browser.page.answers).toEqual([
      { accept: true, text: 'Grace' },
      { accept: true, text: 'Ada' },
    ]);
    expect(none).toMatchObject({ status: 'failed', output: expect.stringContaining('No alert is open') as string });
    expect((await pageOf(main, id))?.alert).toBeUndefined();
  });

  it('shows the agent an alert before it answers it', async () => {
    const { main, id, browser, machine } = await withBrowser({ turns: [{ chunks: [opens, { hold: 'asks' }, answers(true), { hold: 'read' }, answers(false)] }] });
    await ran(main, id, 1);
    browser.page.events.alert({ kind: 'confirm', text: 'Delete it all?' });
    machine.release('asks');
    const unread = (await ran(main, id, 2))[1]!;

    expect(unread).toMatchObject({ status: 'failed', output: expect.stringContaining('confirm: Delete it all?') as string });
    expect(browser.page.answers).toEqual([]);
    machine.release('read');
    await ran(main, id, 3);

    expect(browser.page.answers).toEqual([{ accept: false }]);
  });

  it('leaves to the user the alert of a frame the agent may not use, and every alert while they have control', async () => {
    const { main, id, browser, machine } = await withBrowser({ turns: [{ chunks: [opens, { hold: 'asks' }, loomTool('browser_status'), answers(true), { hold: 'taken' }, answers(true), loomTool('browser_snapshot')] }] });
    await ran(main, id, 1);
    browser.page.events.alert({ kind: 'confirm', text: 'Pay 100?', site: 'bank.test' });
    machine.release('asks');
    const [, status, framed] = await ran(main, id, 3);

    expect(framed).toMatchObject({ status: 'failed', output: expect.stringContaining('comes from a frame of bank.test') as string });
    for (const { output } of [status!, framed!]) expect(output).not.toContain('Pay 100?');

    const shown = (await pageOf(main, id))!.alert!.id;
    await main.api.invoke('browser.answer', { id, alert: shown - 1, answer: { accept: true } });
    expect(browser.page.answers).toEqual([]);
    await main.api.invoke('browser.answer', { id, alert: shown, answer: { accept: true } });
    expect(browser.page.answers).toEqual([{ accept: true }]);
    await main.api.invoke('browser.control', { id, control: 'user' });
    browser.page.events.alert({ kind: 'alert', text: 'Saved' });
    machine.release('taken');
    const [refused, read] = (await ran(main, id, 5)).slice(3);

    expect(refused!.output).toContain('The user has control');
    expect(read!.output).toContain('so they answer it');
    expect(browser.page.answers).toHaveLength(1);
  });
});
