import { afterEach, describe, expect, it } from 'vitest';
import { ElementGone, NoSuchOption } from '../../src/main/browser/page-action';
import { PageLate } from '../../src/main/browser/time-limit';
import type { BrowserPage } from '../../src/shared/browser';
import { eventually, type MainHarness } from './harness';
import { pageOf, ran, withBrowser, type StandInPage } from './browser';
import { loomTool } from './nested-sessions';

const shop = (page: StandInPage) => {
  page.tree = [
    { id: 11, role: 'textbox', name: 'Name', depth: 0 },
    { id: 12, role: 'button', name: 'Add', depth: 0 },
    { id: 13, role: 'combobox', name: 'Size', depth: 0 },
  ];
};
const looks = [loomTool('browser_open', { address: '3000' }), loomTool('browser_snapshot')];
const act = (action: string, args: Record<string, unknown> = {}) => loomTool('browser_act', { action, ...args });

describe('browser_act', () => {
  it('does each action on the element of a reference, named in the conversation', async () => {
    const { main, id, browser } = await withBrowser({
      prepare: shop,
      turns: [
        {
          chunks: [
            ...looks,
            act('type', { ref: 'e1', text: 'Grace', replace: true }),
            act('press', { ref: 'e1', key: 'Enter' }),
            act('click', { ref: 'e2' }),
            act('click', { x: 10, y: 20, double: true }),
            act('hover', { ref: 'e2' }),
            act('select', { ref: 'e3', option: 'Large' }),
            act('scroll', { deltaY: 300 }),
            act('drag', { ref: 'e2', toRef: 'e1' }),
          ],
        },
      ],
    });

    const cards = (await ran(main, id, 10)).slice(2);

    expect(cards.map(({ status }) => status)).toEqual(cards.map(() => 'completed'));
    expect(browser.page.did).toEqual([
      { kind: 'type', at: { node: 11 }, text: 'Grace', replace: true },
      { kind: 'press', node: 11, key: 'Enter' },
      { kind: 'click', at: { node: 12 } },
      { kind: 'click', at: { x: 10, y: 20 }, double: true },
      { kind: 'hover', at: { node: 12 } },
      { kind: 'select', node: 13, option: 'Large' },
      { kind: 'scroll', by: { x: 0, y: 300 } },
      { kind: 'drag', from: { node: 12 }, to: { node: 11 } },
    ]);
    expect(cards.map(({ subject }) => subject)).toEqual(['Type in “Name”', 'Press Enter', 'Click “Add”', 'Click the point 10, 20', 'Hover over “Add”', 'Choose “Large” in “Size”', 'Scroll the page', 'Drag “Add” to “Name”']);
  });

  it('shows what it does while it does it', async () => {
    const seen: BrowserPage[] = [];
    const { main, id, browser, machine } = await withBrowser({ prepare: shop, turns: [{ chunks: [...looks, { hold: 'type' }, act('type', { ref: 'e1', text: 'Grace' })] }] });
    await ran(main, id, 2);
    let finish = () => {};
    browser.page.onAct = () => new Promise<void>((done) => (finish = done));
    main.api.subscribe('browserPage', (page) => page && seen.push(page), { sessionId: id });
    machine.release('type');

    await eventually(() => browser.page.did[0]);
    expect((await pageOf(main, id))?.acting).toBe('Typing in “Name”');
    finish();
    await ran(main, id, 3);

    expect((await pageOf(main, id))?.acting).toBeUndefined();
  });

  it('answers with what changed: the address, an alert, new errors', async () => {
    const { main, id, browser, machine } = await withBrowser({ prepare: shop, turns: [{ chunks: [...looks, { hold: 'act' }, act('click', { ref: 'e2' }), act('hover', { ref: 'e2' }), act('press', { key: 'Enter' })] }] });
    await ran(main, id, 2);
    browser.page.onAct = ({ kind }) => {
      const { events } = browser.page;
      if (kind === 'click') {
        events.navigated('http://localhost:3000/cart', { sameDocument: true });
        events.failed({ text: 'TypeError: no cart', site: 'localhost' });
      }
      if (kind !== 'press') return;
      events.alert({ kind: 'confirm', text: 'Buy it all?' });
      return new Promise(() => {});
    };
    machine.release('act');

    const [, , moved, same, alerted] = await ran(main, id, 5);

    expect(moved!.output).toContain('What changed:\n<page-content');
    expect(moved!.output).toContain('address: http://localhost:3000/cart\nerrors and failed requests since the last read:\n- TypeError: no cart');
    expect(same!.output).toBe("Done. The address didn't change, and the page logged no new error.");
    expect(alerted!.output).toContain('confirm: Buy it all?');
    expect(alerted!.status).toBe('completed');
  });

  it.each([
    [new ElementGone('No node with given id'), 'The element e2 is gone'],
    [new PageLate("the page didn't answer"), 'The action may have worked'],
    [new NoSuchOption(['Small', 'Large']), '- Small\n- Large'],
    [new Error('the element keeps moving'), "Loom couldn't do this: the element keeps moving."],
  ])('says plainly why it could not: %s', async (failure, why) => {
    const { main, id, browser } = await withBrowser({ prepare: (page) => (shop(page), (page.onAct = () => Promise.reject(failure))), turns: [{ chunks: [...looks, act('click', { ref: 'e2' })] }] });

    const [, , failed] = await ran(main, id, 3);

    expect(failed).toMatchObject({ status: 'failed', output: expect.stringContaining(why) as string });
    expect(browser.page.did).toHaveLength(1);
  });

  it('refuses a reference it never gave, one of a page left, and an action it can’t read', async () => {
    const { main, id, browser, machine } = await withBrowser({ prepare: shop, turns: [{ chunks: [...looks, act('click', { ref: 'e9' }), { hold: 'left' }, act('click', { ref: 'e2' }), act('jump'), act('click'), act('scroll')] }] });
    await ran(main, id, 3);
    browser.page.events.navigated('http://localhost:3000/cart', { sameDocument: false });
    machine.release('left');

    const cards = (await ran(main, id, 7)).slice(2);

    expect(cards.map(({ status }) => status)).toEqual(cards.map(() => 'failed'));
    expect(cards.map(({ output }) => output!.slice(0, 20))).toEqual(['The element e9 is gon', 'The element e2 is gon', 'The action is click, ', 'Give what to click: a', 'Give how far to scrol'].map((start) => start.slice(0, 20)));
    expect(browser.page.did).toEqual([]);
  });
});

describe('who has control', () => {
  it('stops the agent’s action when the user takes it, and refuses the next, though the agent can still read', async () => {
    const { main, id, browser, machine } = await withBrowser({ prepare: shop, turns: [{ chunks: [...looks, { hold: 'act' }, act('type', { ref: 'e1', text: 'Grace' }), act('click', { ref: 'e2' }), loomTool('browser_open', { address: '3000' }), loomTool('browser_snapshot'), loomTool('browser_wait_for', { text: 'Add' }), loomTool('browser_status'), { hold: 'back' }, act('click', { ref: 'e2' })] }] });
    await ran(main, id, 2);
    let stopped: unknown;
    browser.page.onAct = (_action, signal) => new Promise((_, reject) => signal.addEventListener('abort', () => reject((stopped = signal.reason))));
    machine.release('act');
    await eventually(() => browser.page.did[0]);

    await main.api.invoke('browser.control', { id, control: 'user' });
    const [, , typed, clicked, opened, read, waited, status] = await ran(main, id, 8);

    expect(stopped).toBe('taken');
    expect(typed!.output).toContain('The user took control of the page while you were using it, so this may be half done.');
    for (const refused of [clicked, opened]) expect(refused).toMatchObject({ status: 'failed', output: expect.stringContaining("Don't try again: end your turn, or carry on with other work.") as string });
    for (const allowed of [read, waited, status]) expect(allowed!.status).toBe('completed');
    expect(status!.output).toContain('control: the user');
    expect((await pageOf(main, id))?.acting).toBeUndefined();

    browser.page.onAct = () => {};
    await main.api.invoke('browser.control', { id, control: 'agent' });
    machine.release('back');
    const back = (await ran(main, id, 9)).at(-1)!;
    expect(back.status).toBe('completed');
    expect(browser.page.held).toEqual(['agent', 'user', 'agent']);
  });

  it('stops the action under way when the user stops the run', async () => {
    const { main, id, browser, machine } = await withBrowser({ prepare: shop, turns: [{ chunks: [...looks, { hold: 'act' }, act('click', { ref: 'e2' })] }] });
    await ran(main, id, 2);
    let stopped = false;
    browser.page.onAct = (_, signal) => new Promise((done) => signal.addEventListener('abort', () => ((stopped = true), done())));
    machine.release('act');
    await eventually(() => browser.page.did[0]);

    await main.api.invoke('sessions.stop', { id });

    expect(await eventually(() => stopped || undefined)).toBe(true);
  });

  it('stays with the user when they send a prompt', async () => {
    const { main, id } = await withBrowser({ prepare: shop, turns: [{ chunks: looks }, { chunks: [act('click', { ref: 'e2' })] }] });
    await ran(main, id, 2);
    await main.api.invoke('browser.control', { id, control: 'user' });

    await main.api.invoke('sessions.send', { id, prompt: 'Click Add' });

    expect((await ran(main, id, 3)).at(-1)!.output).toContain('The user has control');
    expect((await pageOf(main, id))?.control).toBe('user');
  });

  it('lets the user scroll the page, whoever has control', async () => {
    const { main, id, browser } = await withBrowser();
    await main.api.invoke('browser.open', { id, address: '3000' });
    const wheel = { at: { x: 5, y: 6 }, by: { x: 0, y: 120 } };

    await main.api.invoke('browser.scroll', { id, ...wheel });
    await main.api.invoke('browser.control', { id, control: 'user' });
    await main.api.invoke('browser.scroll', { id, ...wheel });

    expect(browser.page.scrolled).toEqual([wheel, wheel]);
  });
});

describe('browser_wait_for', () => {
  let ticking: NodeJS.Timeout | undefined;
  const ticks = (main: MainHarness) => (ticking = setInterval(() => main.clock.advance(100), 5));
  afterEach(() => clearInterval(ticking));

  it('waits for a text, an element or an address to be there or gone', async () => {
    const { main, id, browser, machine } = await withBrowser({
      prepare: shop,
      turns: [{ chunks: [...looks, loomTool('browser_wait_for', { element: 'button "Add"' }), { hold: 'wait' }, loomTool('browser_wait_for', { text: 'Saved', seconds: 60 }), loomTool('browser_wait_for', { text: 'Saved', gone: true, seconds: 60 }), loomTool('browser_wait_for', { address: '/orders/', seconds: 60 })] }],
    });
    await ran(main, id, 3);
    ticks(main);
    machine.release('wait');
    const { page } = browser;
    await eventually(async () => ((await pageOf(main, id))?.acting === 'Waiting for “Saved”' ? true : undefined));
    page.tree = [{ id: 20, role: 'StaticText', name: 'Saved at 10:04', depth: 0 }];
    await ran(main, id, 4);
    page.tree = [];
    await ran(main, id, 5);
    page.events.navigated('http://localhost:3000/orders/7', { sameDocument: true });

    const cards = (await ran(main, id, 6)).slice(2);

    expect(cards.map(({ output }) => output)).toEqual(['It is there.', 'It is there.', 'It is gone.', 'It is there.']);
  });

  it('gives up after its time, and refuses to wait for nothing', async () => {
    const { main, id } = await withBrowser({ prepare: shop, turns: [{ chunks: [...looks, loomTool('browser_wait_for', { text: 'Saved', seconds: 0.2 }), loomTool('browser_wait_for')] }] });
    ticks(main);

    const [late, nothing] = (await ran(main, id, 4)).slice(2);

    expect(late).toMatchObject({ status: 'failed', output: expect.stringContaining('Not after 0.2 seconds') as string });
    expect(nothing).toMatchObject({ status: 'failed', output: expect.stringContaining('one thing to wait for') as string });
  });
});
