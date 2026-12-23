import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import type { Attachment, EnvironmentStatus, LoomApi, ToolItem, TranscriptItem } from '../src/shared/api';
import type { PreloadedApi } from '../src/shared/list-changes';
import type { BrowserPage } from '../src/shared/browser';
import { Machine } from '../test/seam-a/machine';

const appDir = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const SITES = '--host-resolver-rules=MAP *.test 127.0.0.1';
const args = [SITES, ...(process.env.CI && process.platform === 'linux' ? ['--no-sandbox'] : []), ...(process.env.LOOM_SMOKE_HEADLESS ? ['--ozone-platform=headless'] : []), appDir];

const SHOP = `<!doctype html><title>Shop</title><h1>Shop</h1>
<label>Name <input></label><button>Add</button><ul></ul>
<script>
  document.querySelector('button').onclick = () => {
    const item = document.createElement('li');
    item.textContent = document.querySelector('input').value;
    document.querySelector('ul').append(item);
  };
</script>`;

const framed = (site: string) => `<!doctype html><title>Framed</title><button>Own</button>
<div style="height:600px"></div><iframe id="other" src="http://${site}/secret" style="width:300px;height:200px;border:0;margin-left:50px"></iframe><div style="height:600px"></div>`;

const PAGES: Record<string, string> = {
  '/secret': '<!doctype html><title>Secret</title><body style="margin:0;background:red"><input autofocus aria-label="Amount" style="width:280px;height:180px">',
  '/links': '<title>Links</title><h1>Links</h1><button onclick="location.href = document.body.dataset.to">Leave</button>',
  '/sign-in': '<title>Sign in</title><h1>Sign in</h1><script>window.opener.postMessage([typeof require, typeof process, typeof window.loom].join(), "*")</script>',
  '/': SHOP,
  '/form': `<!doctype html><title>Form</title><script>window.say = (text) => document.querySelector('output').append(text + '. ');</script>
<input aria-label="Name" value="Ada"><input aria-label="Day" type="date"><select aria-label="Size"><option>Small</option><option>Large</option></select>
<button onclick="setTimeout(() => say('Saved ' + [...document.querySelectorAll('input, select')].map((field) => field.value).join(' ')), 400)">Save</button>
<button onclick="this.remove()">Vanish</button><button onclick="alert('Sure?')">Ask</button><button onclick="window.open('/')">Pop up</button>
<output></output>
<div role="button" aria-label="Card" style="width:60px;height:40px;background:tan" onmousedown="this.held = true"></div>
<div role="button" aria-label="Bin" style="width:60px;height:40px;background:teal" onmouseup="say(document.querySelector('[aria-label=Card]').held ? 'Binned' : 'Missed')"></div>
<div style="height:3000px"></div><button onclick="say(scrollY > 500 ? 'Scrolled' : 'Not scrolled')">Far</button>
<iframe srcdoc="<button onclick=&quot;parent.say('Framed')&quot;>Inside</button>"></iframe>`,
  '/closes': '<title>Closes</title><script>if (!localStorage.closed) setTimeout(() => window.close(), 300, (localStorage.closed = 1))</script>',
  '/errors': '<title>Errors</title><h1>Errors</h1><script>const again = () => (console.error("again and again " + Math.random()), setTimeout(again)); for (let i = 0; i < 20; i++) again()</script>',
  '/missing': '<title>Missing</title><h1>Missing</h1><img src="/not-there.png"><script>setTimeout(() => cart.add(1))</script>',
  '/stuck': '<title>Stuck</title><h1>Stuck</h1><script>setTimeout(() => { for (;;); }, 500)</script>',
};

let userDataDir: string;
let machine: Machine;
let server: Server;
let address: string;
let visits: string[];
let app: ElectronApplication;
let window: Page;

test.beforeEach(async () => {
  userDataDir = mkdtempSync(join(tmpdir(), 'loom-browser-'));
  machine = new Machine();
  visits = [];
  server = createServer(({ url = '/', headers }, response) => {
    visits.push(headers.host + url);
    if (url === '/to-bank') return response.writeHead(302, { location: `http://${at('bank.test')}/secret` }).end();
    if (url === '/framed') return response.writeHead(200, { 'content-type': 'text/html' }).end(framed(at(headers.host!.startsWith('a.') ? 'b.shop.test' : 'bank.test')));
    if (url === '/to-a-file') return response.writeHead(302, { location: 'file:///etc/hostname' }).end();
    if (!(url in PAGES)) return response.writeHead(404).end();
    response.writeHead(200, { 'content-type': 'text/html' }).end(PAGES[url]);
  });
  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
  address = `http://localhost:${(server.address() as AddressInfo).port}`;
  machine.installOpencode({ version: 'opencode v2.1.4', integrations: [{ id: 'anthropic', name: 'Anthropic', connections: [{ type: 'api' }] }], acp: { turns: [{ chunks: ['Done'] }], promptTurns: agentTurns() } });
  app = await electron.launch({ args, env: { ...machine.bridgeEnv(), LOOM_USER_DATA_DIR: userDataDir } });
  window = await app.firstWindow({ timeout: 20_000 });
  if (process.env.LOOM_SMOKE_HEADLESS) await window.setViewportSize({ width: 1400, height: 900 });
  await window.evaluate(async (path) => {
    const loom = (globalThis as unknown as { loom: LoomApi }).loom;
    await new Promise<void>((ready) => loom.subscribe('environments', (all: EnvironmentStatus[]) => all.some((e) => e.agents?.some((a) => a.state === 'ready')) && ready()));
    await loom.invoke('settings.set', { browser: true });
    const project = await loom.invoke('projects.link', { path });
    await loom.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Build the shop' });
  }, machine.gitRepo('shop'));
  await window.getByRole('complementary', { name: 'Inbox' }).getByRole('button', { name: 'Build the shop' }).click();
});

test.afterEach(async () => {
  await app?.close();
  server?.close();
  for (const folder of [userDataDir, machine.dir]) rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const at = (host: string) => `${host}:${new URL(address).port}`;

type Turns = NonNullable<NonNullable<Parameters<Machine['installOpencode']>[0]['acp']>['promptTurns']>;

const uses = (name: string, args: Record<string, unknown> = {}) => ({ loomTool: { name, arguments: args } });
const act = (action: string, args: Record<string, unknown>) => uses('browser_act', { action, ...args });
const opens = (path: string) => uses('browser_open', { address: address + path });

function agentTurns(): Turns {
  return {
    'Check the shop': [{ chunks: [opens('/'), uses('browser_snapshot', { image: true }), 'Checked.'] }],
    'Check the errors': [{ chunks: [opens('/missing'), uses('browser_snapshot'), opens('/errors'), uses('browser_snapshot'), 'Checked.'] }],
    'Fill the form': [
      {
        chunks: [
          opens('/form'),
          uses('browser_snapshot'),
          act('type', { ref: 'e1', text: 'Grace', replace: true }),
          act('type', { ref: 'e2', text: '2026-12-24' }),
          act('select', { ref: 'e7', option: 'Large' }),
          act('click', { ref: 'e11' }),
          uses('browser_wait_for', { text: 'Saved Grace 2026-12-24 Large' }),
          act('drag', { ref: 'e16', toRef: 'e17' }),
          uses('browser_wait_for', { text: 'Binned' }),
          act('click', { ref: 'e18' }),
          act('click', { ref: 'e20' }),
          act('click', { ref: 'e14' }),
          act('click', { ref: 'e12' }),
          act('click', { ref: 'e12' }),
          act('press', { ref: 'e1', key: 'End' }),
          act('press', { key: '!' }),
          uses('browser_snapshot'),
          'Filled.',
        ],
      },
    ],
    'Ask first': [{ chunks: [opens('/form'), uses('browser_snapshot'), act('click', { ref: 'e13' }), uses('browser_snapshot'), 'Asked.'] }],
    'Share the page': [
      { chunks: [opens('/form'), uses('browser_snapshot'), { hold: 'taken' }, act('click', { ref: 'e12' }), uses('browser_snapshot'), { hold: 'given back' }, act('click', { ref: 'e12' }), 'Shared.'] },
    ],
    'Go to the bank': [{ chunks: [opens('/to-bank'), uses('browser_snapshot'), opens('/links'), uses('browser_snapshot'), { hold: 'link' }, act('click', { ref: 'e3' }), uses('browser_snapshot'), 'Went.'] }],
    'Look at a frame': [
      { chunks: [opens('/framed'), uses('browser_snapshot', { image: true }), act('scroll', { deltaY: 500 }), { hold: 'scrolled' }, act('click', { x: 200, y: 250 }), { hold: 'focused' }, act('press', { key: 'a' }), act('type', { text: 'abc' }), uses('browser_snapshot', { image: true }), 'Looked.'] },
    ],
    'Look at a near frame': [
      { chunks: [uses('browser_open', { address: `http://${at('a.shop.test')}/framed` }), uses('browser_snapshot', { image: true }), act('scroll', { deltaY: 500 }), { hold: 'scrolled' }, act('click', { x: 200, y: 250 }), { hold: 'focused' }, act('press', { key: 'a' }), act('type', { text: 'abc' }), uses('browser_snapshot', { image: true }), 'Looked.'] },
    ],
    'Check the stuck page': [{ chunks: [opens('/stuck'), { hold: 'stuck' }, uses('browser_snapshot'), opens('/'), uses('browser_snapshot'), 'Checked.'] }],
  };
}

async function start(prompt: string): Promise<number> {
  const id = await window.evaluate(async (text) => {
    const loom = (globalThis as unknown as { loom: LoomApi }).loom;
    return (await loom.invoke('sessions.create', { projectId: 1, workingCopy: 'checkout', prompt: text })).id;
  }, prompt);
  return id;
}

async function ran(sessionId: number, calls: number): Promise<ToolItem[]> {
  await expect.poll(async () => (await toolCards(sessionId)).filter(({ status }) => status !== 'running').length, { timeout: 40_000 }).toBeGreaterThanOrEqual(calls);
  return toolCards(sessionId);
}

const toolCards = (sessionId: number) =>
  window.evaluate(
    (id) =>
      new Promise<ToolItem[]>((answer) => {
        const loom = (globalThis as unknown as { loom: PreloadedApi }).loom;
        const items = new Map<number, TranscriptItem>();
        const stop = loom.subscribe('transcript', ({ changed }) => changed.forEach(([index, item]) => items.set(index, item)), { sessionId: id });
        setTimeout(() => (stop(), answer([...items.values()].filter((item) => item.kind === 'tool'))), 200);
      }),
    sessionId,
  );

async function showPanel(): Promise<void> {
  await window.getByRole('button', { name: 'Show the Side area' }).click();
  await window.getByRole('button', { name: 'Add a Panel to the Side area' }).click();
  await window.getByRole('menuitem', { name: 'Browser' }).click();
}

async function open(path = '/'): Promise<void> {
  const field = window.getByRole('textbox', { name: 'Address' });
  await field.fill(address + path);
  await field.press('Enter');
}

const page = () =>
  window.evaluate(
    () =>
      new Promise<BrowserPage | null>((answer) => {
        const loom = (globalThis as unknown as { loom: LoomApi }).loom;
        const stop = loom.subscribe('browserPage', (value) => (queueMicrotask(() => stop()), answer(value)), { sessionId: 1 });
      }),
  );

const inPage = <T>(script: string): Promise<T> =>
  app.evaluate(({ webContents, session }, code) => {
    const own = webContents.getAllWebContents().findLast((contents) => contents.session === session.fromPartition('persist:loom-browser'));
    return own!.executeJavaScript(code) as Promise<never>;
  }, script) as Promise<T>;

test('shows a local page, out of reach of Loom and of the machine', async () => {
  await showPanel();
  await open();
  await expect.poll(page).toMatchObject({ url: `${address}/`, title: 'Shop', loading: false });

  expect(await inPage(`[typeof require, typeof process, typeof window.loom, typeof window.loomTelemetry, typeof window.__SENTRY_IPC__, String(window.opener), window.parent === window]`)).toEqual(['undefined', 'undefined', 'undefined', 'undefined', 'undefined', 'null', true]);
  expect(await inPage(`Promise.all([fetch('loom-html://1/1').then(() => 'read', () => 'refused'), fetch('file:///etc/hostname').then(() => 'read', () => 'refused'), new Promise((done) => navigator.geolocation.getCurrentPosition(() => done('told'), () => done('refused'))), Notification.requestPermission()])`)).toEqual(['refused', 'refused', 'refused', 'denied']);
  expect(await inPage(`String(window.open('${address}/'))`)).toBe('null');

  for (const elsewhere of ['file:///etc/hostname', 'loom-html://1/1', 'chrome://version']) await inPage(`location.href = ${JSON.stringify(elsewhere)}; 1`).catch(() => undefined);
  await window.waitForTimeout(500);
  expect(await inPage('location.origin')).toBe(address);

  await inPage(`location.href = '/to-a-file'; 1`).catch(() => undefined);
  await expect.poll(page).toMatchObject({ problem: { kind: 'unreachable' } });
});

test('says that a page closed itself or crashed, and opens it again', async () => {
  await showPanel();
  await open('/closes');
  await expect(window.getByText('The page closed itself')).toBeVisible();
  await window.getByRole('button', { name: 'Open it again' }).click();
  await expect.poll(page).toMatchObject({ title: 'Closes' });

  await open();
  await expect.poll(page).toMatchObject({ title: 'Shop' });
  await app.evaluate(({ webContents, session }) => webContents.getAllWebContents().find((contents) => contents.session !== session.defaultSession)!.forcefullyCrashRenderer());
  await expect(window.getByText('The page crashed')).toBeVisible();
  await window.getByRole('button', { name: 'Open it again' }).click();
  await expect.poll(() => inPage('document.title')).toBe('Shop');
});

test('lets the agent open and read a page through the bridge, and shows it to the user', async () => {
  const [opened, read] = await ran(await start('Check the shop'), 2);

  expect(opened).toMatchObject({ subject: `Open ${address}/`, status: 'completed' });
  expect(read!.output).toMatch(/- heading "Shop" level=1 \[ref=e1\]\n[\s\S]*- textbox "Name" \[ref=e\d+\]\n- button "Add" \[ref=e\d+\]/);
  expect(read!.output).toContain('[image/png ');
  await window.getByRole('complementary', { name: 'Inbox' }).getByRole('button', { name: 'Check the shop' }).click();
  await expect(window.getByRole('textbox', { name: 'Address' })).toHaveValue(new RegExp(new URL(address).host));
  await window.getByRole('button', { name: 'Worked · 2 calls' }).click();
  await expect(window.getByRole('button', { name: 'Open Screenshot.png' })).toBeVisible();
});

test('gives the agent the errors of a page, and outlives an endless loop of them', async () => {
  const [, missing, , errors] = await ran(await start('Check the errors'), 4);

  expect(missing!.output).toContain('ReferenceError: cart is not defined');
  expect(missing!.output).toContain(`404 (Not Found) (${address}/not-there.png)`);
  expect(errors!.output).toContain('- heading "Errors"');
  expect(errors!.output).toContain('some are missing');
});

test('tells the agent when the page is stuck, and opens another', async () => {
  const id = await start('Check the stuck page');
  await ran(id, 1);
  await window.waitForTimeout(1_000);
  machine.release('stuck');
  const [, stuck, , read] = await ran(id, 4);

  expect(stuck!.status).toBe('failed');
  expect(stuck!.output).toContain("didn't answer");
  expect(read!.output).toContain('- heading "Shop"');
});

test('lets the agent use the page as a user would, while the page is hidden', async () => {
  const cards = await ran(await start('Fill the form'), 17);

  expect(cards.filter(({ status }) => status !== 'completed').map(({ subject }) => subject)).toEqual(['Click “Vanish”']);
  expect(cards.filter(({ subject }) => subject === 'Click “Vanish”')[1]!.output).toContain('is gone');
  expect(cards.find(({ subject }) => subject === 'Click “Pop up”')!.output).toContain(`Loom refused a popup to ${address}/`);
  const { output } = cards.at(-1)!;
  expect(output).toContain('- textbox "Name" value="Grace!" focused');
  for (const outcome of ['Saved Grace 2026-12-24 Large.', 'Binned.', 'Scrolled.', 'Framed.']) expect(output).toContain(`- text "${outcome}"`);
});

test('leaves the page to the user who takes control, until it is given back', async () => {
  const id = await start('Share the page');
  await ran(id, 2);
  const inbox = window.getByRole('complementary', { name: 'Inbox' });
  await inbox.getByRole('button', { name: 'Working', exact: true }).click();
  await inbox.getByRole('button', { name: 'Share the page' }).click();
  await window.getByRole('button', { name: 'Take control' }).click();
  await window.getByRole('button', { name: 'Give back' }).waitFor();
  machine.release('taken');
  const [, , refused, read] = await ran(id, 4);
  await window.getByRole('button', { name: 'Give back' }).click();
  machine.release('given back');
  const [, , , , clicked] = await ran(id, 5);

  expect(refused).toMatchObject({ status: 'failed', output: expect.stringContaining('user has control') });
  expect(read!.output).toContain('- button "Vanish"');
  expect(clicked!.status).toBe('completed');
  expect(await inPage(`document.body.innerText.includes('Vanish')`)).toBe(false);
});

test('tells the agent that an alert waits for the user', async () => {
  test.skip(!!process.env.LOOM_SMOKE_HEADLESS, 'a native box needs a display');
  const [, , asked, read] = await ran(await start('Ask first'), 4);

  expect(asked!.output).toContain('alert: Sure?');
  expect(read).toMatchObject({ status: 'failed', output: expect.stringContaining('Only the user can answer it') });
});

const attached = (id: number, { name, hash }: Attachment) =>
  window.evaluate(async (what) => btoa(String.fromCodePoint(...(await (globalThis as unknown as { loom: LoomApi }).loom.invoke('sessions.attachment', what)))), { id, name, hash });

const colours = (png: string) =>
  app.evaluate(({ nativeImage }, data) => {
    const pixels = nativeImage.createFromBuffer(Buffer.from(data, 'base64')).toBitmap();
    const count = (colour: number[]) => {
      let found = 0;
      for (let at = 0; at < pixels.length; at += 4) if (colour.every((part, i) => pixels[at + i] === part)) found++;
      return found;
    };
    return { red: count([0, 0, 255, 255]), grey: count([128, 128, 128, 255]) };
  }, png);

async function viewWorking(title: string): Promise<void> {
  const inbox = window.getByRole('complementary', { name: 'Inbox' });
  await inbox.getByRole('button', { name: title }).click();
}

test('asks before the agent reaches a site, through a redirect or a link, and sends it nothing until then', async () => {
  const id = await start('Go to the bank');
  await viewWorking('Go to the bank');
  await expect(window.getByRole('group', { name: 'Approval request' })).toContainText('bank.test');
  expect(visits.filter((visit) => visit.startsWith('bank'))).toEqual([]);
  await window.getByRole('button', { name: 'Approve once' }).click();
  const [opened, read, , links] = await ran(id, 4);
  expect(opened!.output).toContain(`address: http://${at('bank.test')}/secret`);
  expect(read!.output).toContain('- textbox "Amount"');
  expect(links!.output).toContain('- heading "Links"');
  visits = [];
  await inPage(`document.body.dataset.to = 'http://${at('bank.test')}/secret'`);
  machine.release('link');
  await window.getByRole('button', { name: 'Deny' }).click();
  const cards = await ran(id, 6);

  expect(visits).toEqual([]);
  expect(cards[4]!.output).toContain('Loom stopped the page from going to bank.test: the user has not allowed it');
  expect(await inPage('document.title')).toBe('Links');
});

for (const [prompt, own] of [['Look at a frame', 'localhost'], ['Look at a near frame', 'a.shop.test']] as const) {
  test(`keeps the agent out of a frame of a site it may not use, on ${own}`, async () => {
    await window.evaluate(() => (globalThis as unknown as { loom: LoomApi }).loom.invoke('settings.setBrowserSite', { site: 'a.shop.test', allowed: true }));
    const id = await start(prompt);
    await ran(id, 3);
    await window.waitForTimeout(500);
    machine.release('scrolled');
    await ran(id, 4);
    await inPage(`document.querySelector('iframe').focus()`);
    await window.waitForTimeout(300);
    machine.release('focused');
    const cards = await ran(id, 7);

    expect(cards.map(({ status }) => status)).toEqual(['completed', 'completed', 'completed', 'failed', 'failed', 'failed', 'completed']);
    for (const { output } of cards.slice(3, 6)) expect(output).toContain("the user hasn't allowed you to use");
    for (const { output } of [cards[1]!, cards[6]!]) expect(output).not.toContain('Amount');
    const [above, whole] = await Promise.all([cards[1]!, cards[6]!].map(async ({ images }) => colours(await attached(id, images![0]!))));
    expect(above).toEqual({ red: 0, grey: expect.any(Number) });
    expect(whole).toEqual({ red: 0, grey: 300 * 200 });
  });
}

test('opens a popup in its own window while the user has control, and none while the agent has it', async () => {
  await showPanel();
  await open('/links');
  await expect.poll(page).toMatchObject({ title: 'Links' });
  await window.getByRole('button', { name: 'Take control' }).click();
  await inPage(`window.said = new Promise((done) => addEventListener('message', ({ data }) => done(data))); window.opened = window.open('http://${at('login.test')}/sign-in'); 1`);
  expect(await inPage('window.said')).toBe('undefined,undefined,undefined');
  const windows = () => app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows().map((one) => one.getTitle()));
  await expect.poll(windows).toContain(`http://${at('login.test')}`);
  await window.getByRole('button', { name: 'Give back' }).click();
  await expect.poll(windows).toHaveLength(1);
  expect(await inPage(`String(window.open('/'))`)).toBe('null');
});
