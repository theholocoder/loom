import { describe, expect, it } from 'vitest';
import { DEFAULT_SESSION_PANELS, panelsIn } from '../../src/shared/panels';
import { waitFor } from './harness';
import { loaded, pageOf, WITH_BROWSER, withBrowser } from './browser';

describe('the page of a Session', () => {
  it('is off until the experiment is turned on', async () => {
    const { main, id, browser } = await withBrowser({ on: false });

    await expect(main.api.invoke('browser.open', { id, address: 'localhost:3000' })).rejects.toThrow('turned off');

    expect(browser.pages).toEqual([]);
  });

  it('opens an address, then goes to another in the same page', async () => {
    const { main, id, browser } = await withBrowser();

    await main.api.invoke('browser.open', { id, address: 'localhost:3000' });
    await loaded(main, id);
    browser.page.events.titled('Shop');
    expect(await pageOf(main, id)).toEqual({ url: 'http://localhost:3000/', title: 'Shop', loading: false, control: 'agent' });
    await main.api.invoke('browser.open', { id, address: 'localhost:3000/cart' });

    expect(browser.pages).toHaveLength(1);
    expect(browser.page.loaded).toEqual(['http://localhost:3000/', 'http://localhost:3000/cart']);
  });

  it('refuses what is not a web address', async () => {
    const { main, id, browser } = await withBrowser();

    await expect(main.api.invoke('browser.open', { id, address: 'file:///etc/passwd' })).rejects.toThrow('only opens http and https');

    expect(browser.pages).toEqual([]);
  });

  it('says when it crashed, closed itself or can’t be reached, and opens again on reload', async () => {
    const { main, id, browser } = await withBrowser();
    await main.api.invoke('browser.open', { id, address: '3000' });
    await loaded(main, id);

    browser.page.events.crashed();
    expect((await pageOf(main, id))?.problem).toEqual({ kind: 'crashed' });
    await main.api.invoke('browser.reload', { id });
    expect(browser.page.reloads).toBe(1);

    browser.page.events.closed();
    expect((await pageOf(main, id))?.problem).toEqual({ kind: 'closed' });
    await main.api.invoke('browser.reload', { id });
    expect(browser.pages).toHaveLength(2);
    await loaded(main, id);

    browser.page.events.unreachable('ERR_CONNECTION_REFUSED');
    expect((await pageOf(main, id))?.problem).toEqual({ kind: 'unreachable', why: 'ERR_CONNECTION_REFUSED' });
    await main.api.invoke('browser.reload', { id });
    expect(browser.page.loaded).toEqual(['http://localhost:3000/', 'http://localhost:3000/']);
    expect((await pageOf(main, id))?.problem).toBeUndefined();
  });

  it('keeps running while hidden, and ends with its Panel', async () => {
    const { main, id, browser } = await withBrowser();
    await main.api.invoke('sessions.setPanels', { id, panels: WITH_BROWSER });
    await main.api.invoke('browser.open', { id, address: '3000' });

    await main.api.invoke('sessions.setPanels', { id, panels: { ...WITH_BROWSER, side: { ...WITH_BROWSER.side, open: false } } });
    expect(browser.page.closed).toBe(false);
    await main.api.invoke('sessions.setPanels', { id, panels: DEFAULT_SESSION_PANELS });

    expect(browser.page.closed).toBe(true);
    expect(await pageOf(main, id)).toBeNull();
  });

  it.each(['sessions.archive', 'sessions.delete'] as const)('ends on %s, and leaves the other Session’s page', async (command) => {
    const { main, ids, browser } = await withBrowser({ sessions: 2 });
    for (const id of ids) await main.api.invoke('browser.open', { id, address: '3000' });

    await main.api.invoke(command, { id: ids[0]! });

    await waitFor(main.api, 'browserPage', (page) => page === null, { sessionId: ids[0]! });
    expect(browser.pages.map((page) => page.closed)).toEqual([true, false]);
  });

  it('ends, with its Panel, when the experiment is turned off', async () => {
    const { main, id, browser } = await withBrowser();
    await main.api.invoke('sessions.setPanels', { id, panels: WITH_BROWSER });
    await main.api.invoke('browser.open', { id, address: '3000' });

    await main.api.invoke('settings.set', { browser: false });

    expect(browser.page.closed).toBe(true);
    const panels = await waitFor(main.api, 'panels', () => true, { sessionId: id });
    expect(panelsIn(panels.side)).toEqual(['changes']);
  });

  it('loads again once the browser’s data is cleared', async () => {
    const { main, id, browser } = await withBrowser();
    await main.api.invoke('browser.open', { id, address: '3000' });

    await main.api.invoke('browser.clearData');

    expect([browser.cleared, browser.page.reloads]).toEqual([1, 1]);
  });
});
