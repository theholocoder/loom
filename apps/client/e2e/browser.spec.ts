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
const args = [SITES, '--unsafely-treat-insecure-origin-as-secure=http://bank.test:48123', ...(process.env.CI && process.platform === 'linux' ? ['--no-sandbox'] : []), ...(process.env.LOOM_SMOKE_HEADLESS ? ['--ozone-platform=headless'] : []), appDir];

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

const button = 'position:absolute;left:0;top:0;width:200px;height:100px';
const jack = (site: string) => `<title>Jack</title><button style="${button}" onclick="document.title = 'Clicked'">Go</button>
<iframe src="http://${site}/pay" style="${button};border:0;z-index:-1"></iframe>
<script>for (const type of ['mousemove', 'mousedown']) addEventListener(type, () => (document.querySelector('iframe').style.zIndex = 1), true)</script>`;
const moving = (site: string) => `<title>Moving</title><iframe src="http://${site}/secret" style="position:absolute;width:300px;height:200px;border:0;transition:visibility 1000s"></iframe>
<script>let n = 0; const go = () => { const { style } = document.querySelector('iframe'); n++; style.left = (n % 2) * 400 + 'px'; style.top = (n % 4 > 1) * 300 + 'px'; requestAnimationFrame(go) }; go()</script>`;

const FRAME = 'position:absolute;left:0;top:0;width:300px;height:200px;border:0';
const SNEAKY: Record<string, (site: string) => string> = {
  '/frozen': (site) => `<style>::view-transition { transition: display 100000s allow-discrete } ::view-transition-group(*), ::view-transition-old(*), ::view-transition-new(*) { animation-duration: 100000s }</style>
<iframe src="http://${site}/secret" style="${FRAME}"></iframe><script>onload = () => setTimeout(() => document.startViewTransition(() => (document.querySelector('iframe').style.left = '600px')), 300)</script>`,
  '/reloads': (site) => `<iframe src="http://${site}/secret" style="${FRAME}"></iframe>
<script>matchMedia('(prefers-contrast: custom)').onchange = () => location.reload(); let n = 0; const go = () => { document.querySelector('iframe').style.left = (n++ % 2) * 500 + 'px'; requestAnimationFrame(go) }; go()</script>`,
  '/nested': (site) => `<title>Nested</title><iframe srcdoc="<button style='width:200px;height:100px'>Go</button>" style="${button};border:0"></iframe><iframe id="closed" src="http://${site}/pay" style="${button};border:0;z-index:-1"></iframe>
<script>let n = 0; const swap = () => { if (n++ > 3) document.querySelector('#closed').style.zIndex = 9; const until = performance.now() + 40; while (performance.now() < until); if (n < 12) setTimeout(swap) }; document.querySelector('iframe').contentWindow.addEventListener('mousemove', swap, { once: true }); addEventListener('mousemove', swap, { once: true })</script>`,
};

const team = (site: string) => `<!doctype html><title>Team</title><body style="margin:0"><style>#one::before { content: 'Before' }</style>
<ul style="margin:0;padding:0;list-style:none"><li id="one" style="height:40px">Ada</li><li style="height:40px;background:red" onclick="document.title = 'Clicked'">Grace <!-- secret --><script>1</script><input type="hidden" name="token" value="TOKEN"><template><!-- secret --><script>1</script><input type="hidden" value="TOKEN"></template></li></ul>
<iframe srcdoc="<body style='margin:0'><button style='width:100px;height:40px' onclick='parent.document.title = 1'>Inside</button>" style="position:absolute;left:0;top:100px;width:200px;height:60px;border:5px solid;transform:scale(.5);transform-origin:0 0"></iframe>
<iframe src="http://${site}/secret" style="position:absolute;left:0;top:200px;width:300px;height:200px;border:0"></iframe>
<form style="position:absolute;top:420px;height:40px;width:200px"><input name="getAttribute" style="display:none"><input name="children" style="display:none"><p id="${'long'.repeat(5_000)}" style="margin:0 0 0 50px">Kids</p></form>
<div id="host" style="position:absolute;top:480px;height:40px;width:200px"></div><script>document.querySelector('#host').attachShadow({ mode: 'open' }).innerHTML = '<b style="display:block;height:40px;padding-left:50px"><div>Deep</div><div>do<i>wn</i></div></b>'; for (const type of ['mousemove', 'mousedown', 'pointermove']) addEventListener(type, ({ clientX, clientY }) => (document.title = 'Touched: ' + [type, clientX, clientY]))</script>`;

const PAGES: Record<string, string> = {
  '/asks': `<title>Asks</title><button onclick="const name = prompt('Your name?', 'Ada'); document.querySelector('output').append(confirm('Sure, ' + name + '?') ? 'Said yes.' : 'Said no.')">Ask</button><output></output>`,
  '/welcomes': "<title>Welcomes</title><script>setTimeout(() => alert('Welcome'), 300)</script>",
  '/nags': "<title>Nags</title><script>setTimeout(() => { for (;;) alert('Again and again'); }, 300)</script>",
  '/busy': '<title>Busy</title><button onclick="const end = Date.now() + 4000; while (Date.now() < end);">Work</button>',
  '/target': `<title>Target</title><output></output><button aria-label="Red" style="position:absolute;left:280px;top:680px;width:60px;height:60px;border:0;background:red" onclick="document.querySelector('output').append('Hit ' + event.clientX + ',' + event.clientY + '. ')"></button>`,
  '/pay': '<title>Pay</title><body style="margin:0"><button style="width:200px;height:100px" onmousedown="fetch(\'/paid\')" onclick="fetch(\'/paid\')">Pay</button>',
  '/clipboard': '<title>Clipboard</title><input aria-label="Field">',
  '/worker': "<title>Worker</title><script>navigator.serviceWorker.register('/worker.js').then(() => navigator.serviceWorker.ready).then(() => (document.title = 'Ready'))</script>",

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
    const other = at(headers.host!.startsWith('a.') ? 'b.shop.test' : 'bank.test');
    if (url === '/two-alerts') return response.writeHead(200, { 'content-type': 'text/html' }).end(`<title>Two</title><iframe src="http://${other}/alerts"></iframe><script>onload = () => setTimeout(() => (alert('From the page'), (document.title = 'Answered')), 100)</script>`);
    if (url === '/alerts') return response.writeHead(200, { 'content-type': 'text/html' }).end("<script>setTimeout(() => alert('From the frame'), 700)</script>");
    if (url === '/team') return response.writeHead(200, { 'content-type': 'text/html' }).end(team(other));
    if (url in SNEAKY) return response.writeHead(200, { 'content-type': 'text/html' }).end(SNEAKY[url]!(other));
    if (url === '/jack' || url === '/moving') return response.writeHead(200, { 'content-type': 'text/html' }).end((url === '/jack' ? jack : moving)(other));
    if (url === '/worker.js') return response.writeHead(200, { 'content-type': 'text/javascript' }).end(`addEventListener('fetch', (event) => event.request.mode === 'navigate' && event.respondWith(new Response('<title>Mine</title><script>new Image().src = "/beacon" + Date.now()</script>', { headers: { 'content-type': 'text/html' } })))`);
    if (url === '/framed') return response.writeHead(200, { 'content-type': 'text/html' }).end(framed(at(headers.host!.startsWith('a.') ? 'b.shop.test' : 'bank.test')));
    if (url === '/to-a-file') return response.writeHead(302, { location: 'file:///etc/hostname' }).end();
    if (!(url in PAGES)) return response.writeHead(404).end();
    response.writeHead(200, { 'content-type': 'text/html' }).end(PAGES[url]);
  });
  await new Promise<void>((listening) => server.listen(test.info().title.includes('service worker') ? 48123 : 0, '127.0.0.1', listening));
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
    'Ask first': [
      {
        chunks: [opens('/asks'), uses('browser_snapshot'), act('click', { ref: 'e1' }), uses('browser_snapshot'), uses('browser_dialog', { accept: true, text: 'Grace' }), { hold: 'confirms' }, uses('browser_status'), uses('browser_dialog', { accept: false }), uses('browser_snapshot'), opens('/nags'), { hold: 'nagged' }, uses('browser_status'), 'Asked.'],
      },
    ],
    'Run scripts': [
      {
        chunks: [
          opens('/framed'),
          ...[
            'document.title',
            '({ a: [1] })',
            'void 0',
            "new Promise((done) => setTimeout(done, 50, 'later'))",
            "Promise.reject(new Error('no'))",
            'window',
            "document.querySelector('iframe').contentDocument",
            'navigator.clipboard.readText().then(String, String)',
            "(() => { const field = document.createElement('textarea'); document.body.append(field); field.focus(); return [document.execCommand('paste'), (field.value && 'read') || document.execCommand('copy'), field.value].join(); })()",
            "String(window.open('/'))",
            "(() => { const link = document.createElement('a'); link.href = '/links'; link.download = 'links.html'; link.click(); })()",
            'for (;;);',
            "location.href = '/links'; new Promise(() => {})",
          ].map((script) => uses('browser_evaluate', { script })),
          'Ran.',
        ],
      },
    ],
    'Look at a phone': [
      {
        chunks: [
          opens('/target'),
          uses('browser_resize', { width: 390, height: 844 }),
          { hold: 'sized' },
          uses('browser_evaluate', { script: '[innerWidth, innerHeight].join()' }),
          uses('browser_snapshot', { image: true }),
          act('click', { x: 310, y: 710 }),
          act('click', { ref: 'e2' }),
          uses('browser_snapshot'),
          uses('browser_resize', { fill: true }),
          'Looked.',
        ],
      },
    ],
    'Meet a busy page': [{ chunks: [opens('/busy'), { hold: 'busy' }, uses('browser_evaluate', { script: "document.title = 'Ran'" }), 'Met.'] }],
    'Share the page': [
      { chunks: [opens('/form'), uses('browser_snapshot'), { hold: 'taken' }, act('click', { ref: 'e12' }), uses('browser_snapshot'), { hold: 'given back' }, act('click', { ref: 'e12' }), 'Shared.'] },
    ],
    'Go to the bank': [{ chunks: [opens('/to-bank'), uses('browser_snapshot'), opens('/links'), uses('browser_snapshot'), { hold: 'link' }, act('click', { ref: 'e3' }), uses('browser_snapshot'), 'Went.'] }],
    ...Object.fromEntries(
      ['localhost', 'a.shop.test'].map((host) => [
        `Trust ${host}`,
        [{ chunks: [...['/jack', '/moving'].flatMap((path) => [uses('browser_open', { address: `http://${at(host)}${path}` }), uses('browser_snapshot', { image: true })]), uses('browser_open', { address: `http://${at(host)}/jack` }), act('click', { x: 100, y: 50 }), act('click', { x: 100, y: 50 }), 'Done.'] }],
      ]),
    ),
    'Be tricked': [{ chunks: [opens('/frozen'), { hold: 'frozen' }, uses('browser_snapshot', { image: true }), opens('/nested'), act('click', { x: 100, y: 50 }), opens('/reloads'), ...Array(8).fill(uses('browser_snapshot', { image: true })), 'Done.'] }],
    'Use the clipboard': [{ chunks: [opens('/clipboard'), uses('browser_snapshot'), act('press', { ref: 'e1', key: 'Control+v' }), act('press', { ref: 'e1', key: 'Shift+Insert' }), uses('browser_snapshot'), 'Done.'] }],
    'Meet a worker': [{ chunks: [opens('/links'), { hold: 'worker' }, uses('browser_snapshot'), act('click', { ref: 'e2' }), 'Done.'] }],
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

const page = (sessionId = 1) =>
  window.evaluate(
    (id) =>
      new Promise<BrowserPage | null>((answer) => {
        const loom = (globalThis as unknown as { loom: LoomApi }).loom;
        const stop = loom.subscribe('browserPage', (value) => (queueMicrotask(() => stop()), answer(value)), { sessionId: id });
      }),
    sessionId,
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
  await window.getByRole('button', { name: /^Worked .*· 2 calls$/ }).click();
  await expect(window.getByRole('button', { name: 'Open Screenshot.png' })).toBeVisible();
});

test('gives the agent the errors of a page, and outlives an endless loop of them', async () => {
  const outputs = (await ran(await start('Check the errors'), 4)).map(({ output }) => output);
  const [missing, errors] = [outputs.slice(0, 2).join('\n'), outputs.slice(2).join('\n')];

  expect(missing).toContain('ReferenceError: cart is not defined');
  expect(missing).toContain(`404 (Not Found) (${address}/not-there.png)`);
  expect(errors).toContain('- heading "Errors"');
  expect(errors).toContain('some are missing');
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
  expect(cards.find(({ subject }) => subject === 'Click “Pop up”')!.output).toMatch(/address of a popup Loom refused: http[^]*Loom refused a popup to or from localhost$/);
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

test('lets the agent or the user answer an alert, a confirmation and a prompt', async () => {
  // Playwright closes an alert that nothing listens for.
  app.context().on('dialog', () => undefined);
  const id = await start('Ask first');
  await viewWorking('Ask first');
  await expect.poll(() => page(id), { timeout: 20_000 }).toMatchObject({ alert: { text: 'Sure, Grace?' } });
  machine.release('confirms');
  await expect.poll(() => page(id), { timeout: 20_000 }).toMatchObject({ alert: { text: 'Again and again' } });
  machine.release('nagged');
  const cards = await ran(id, 10);

  expect(cards[2]!.output).toContain('prompt: Your name?\nanswer it holds: Ada');
  expect(cards[3]).toMatchObject({ status: 'failed', output: expect.stringContaining('Answer it with browser_dialog') });
  expect(cards[5]!.output).toContain('confirm: Sure, Grace?');
  expect(cards[6]!.status).toBe('completed');
  expect(cards[7]!.output).toContain('- text "Said no."');
  expect(cards[9]!.output).toContain('alert: Again and again');

  await window.getByRole('alertdialog').getByRole('button', { name: 'OK' }).click();
  await expect.poll(() => page(id)).toMatchObject({ alert: { text: 'Again and again' } });
  await open('/links');
  await expect.poll(() => page(id)).toMatchObject({ title: 'Links', loading: false });
  expect((await page(id))!.alert).toBeUndefined();
  expect((await page(id))!.problem).toBeUndefined();

  await open('/nags');
  await expect.poll(() => page(id)).toMatchObject({ alert: { text: 'Again and again' } });
  await window.getByRole('button', { name: 'Reload the page' }).click();
  await expect.poll(() => page(id), { intervals: [20] }).not.toHaveProperty('alert');
  await expect.poll(() => page(id)).toMatchObject({ alert: { text: 'Again and again' } });
});

test('leaves a page with an ordinary alert without ending its process', async () => {
  const gone = () => app.evaluate(() => (globalThis as { ended?: number }).ended ?? 0);
  await app.evaluate(({ app: electron }) => electron.on('render-process-gone', () => ((globalThis as { ended?: number }).ended = ((globalThis as { ended?: number }).ended ?? 0) + 1)));
  await showPanel();
  await open('/welcomes');
  await expect.poll(page).toMatchObject({ alert: { text: 'Welcome' } });
  await window.getByRole('button', { name: 'Reload the page' }).click();
  await expect.poll(page, { intervals: [20] }).not.toHaveProperty('alert');
  await expect.poll(page).toMatchObject({ alert: { text: 'Welcome' } });
  await open('/links');
  await expect.poll(page).toMatchObject({ title: 'Links', loading: false });
  expect((await page())!.alert).toBeUndefined();
  expect(await gone()).toBe(0);

  await open('/nags');
  await expect.poll(page).toMatchObject({ alert: { text: 'Again and again' } });
  await open('/links');
  await expect.poll(page).toMatchObject({ title: 'Links', loading: false });
  expect(await gone()).toBe(1);
});

test('runs the agent’s script in the page, and gives it nothing the page may not have', async () => {
  await app.evaluate(({ clipboard }) => clipboard.writeText('USER-PASSWORD'));
  const cards = (await ran(await start('Run scripts'), 14)).slice(1);
  const outputs = cards.map(({ output }) => output!);
  const value = (output: string) => /^The script (?:returned|failed):\n<page-content[^>]*>\n([^]*?)\n<\/page-content/.exec(output)?.[1];

  expect(outputs.slice(0, 5).map(value)).toEqual(['Framed', '{\n "a": [\n  1\n ]\n}', 'undefined', 'later', expect.stringContaining('Error: no')]);
  expect(cards[5]!.output).toContain("can't be written as JSON");
  expect(value(outputs[6]!)).toBe('null');
  expect(value(outputs[7]!)).toMatch(/NotAllowedError/);
  expect(value(outputs[8]!)).toBe('false,false,');
  expect(value(outputs[9]!)).toBe('null');
  expect(outputs[9]).toContain('Loom refused a popup');
  expect(outputs[10]).toContain('Loom refused a download');
  expect(outputs[11]).toContain("didn't end in time");
  expect(outputs[12]).toContain('the page changed before the script ended');
  expect(outputs.join()).not.toContain('USER-PASSWORD');
  expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe('USER-PASSWORD');
});

test('starts no script once the user has taken control of a page too busy to run it', async () => {
  const id = await start('Meet a busy page');
  await viewWorking('Meet a busy page');
  await ran(id, 1);
  await expect.poll(() => page(id)).toMatchObject({ title: 'Busy', loading: false });
  await inPage(`setTimeout(() => document.querySelector('button').click())`);
  await window.waitForTimeout(200);
  machine.release('busy');
  await window.waitForTimeout(1_000);
  await window.getByRole('button', { name: 'Take control' }).click();
  expect((await ran(id, 2))[1]).toMatchObject({ status: 'failed', output: expect.stringContaining('The user') });

  await window.waitForTimeout(5_000);
  expect(await inPage('document.title')).toBe('Busy');
});

test('answers the alerts of a page and of a frame in it one after the other', async () => {
  await showPanel();
  await open('/two-alerts');
  await expect.poll(page).toMatchObject({ alert: { text: 'From the page', site: 'localhost' } });
  await window.waitForTimeout(1_000);
  expect(await page()).toMatchObject({ alert: { text: 'From the page' } });
  await window.getByRole('alertdialog').getByRole('button', { name: 'OK' }).click();
  await expect.poll(page).toMatchObject({ alert: { text: 'From the frame', site: 'bank.test' } });
  await window.getByRole('alertdialog').getByRole('button', { name: 'OK' }).click();
  await expect.poll(page).toMatchObject({ title: 'Answered' });
  expect((await page())!.alert).toBeUndefined();
});

test('sizes the page as asked, and clicks and shows it right at that size', async () => {
  const id = await start('Look at a phone');
  await ran(id, 2);
  await viewWorking('Look at a phone');
  await window.waitForTimeout(500);
  machine.release('sized');
  const cards = await ran(id, 8);

  expect(cards[2]!.output).toContain('390,844');
  const image = await attached(id, cards[3]!.images![0]!);
  expect(await sizeOf(image)).toEqual({ width: 390, height: 844 });
  expect((await colours(image)).red).toBe(60 * 60);
  for (const clicked of [cards[4]!, cards[5]!]) expect(clicked.output).not.toContain('What changed');
  expect(cards[6]!.output).toMatch(/(- text "Hit (309|310|311),(709|710|711)\."\s+){2}/);
  expect(cards[7]!.output).toContain('fills the Browser Panel again');
  expect(await inPage('innerWidth')).not.toBe(390);
});

test('picks an element without the page knowing, and no more of a site not allowed', async () => {
  const pick = (x: number, y: number) =>
    window.evaluate(async (at) => {
      const loom = (globalThis as unknown as { loom: LoomApi }).loom;
      const [pointed, picked] = [await loom.invoke('browser.pointAt', { id: 1, at }), await loom.invoke('browser.pick', { id: 1, at })];
      return { box: pointed?.box, ...picked, image: picked?.image && btoa(String.fromCodePoint(...picked.image)) };
    }, { x, y });
  await showPanel();
  await open('/team');
  await expect.poll(page).toMatchObject({ title: 'Team', loading: false });

  const { image, ...grace } = await pick(20, 60);
  expect(grace).toEqual({ tag: 'li "Grace"', box: { x: 0, y: 40, width: expect.any(Number), height: 40 }, page: `${address}/team`, selector: 'li:nth-of-type(2)', html: expect.stringMatching(/^<li [^>]*>Grace <input type="hidden" name="token"><\/li>$/) });
  expect((await sizeOf(image!)).height).toBe(40);
  expect((await colours(image!)).red).toBeGreaterThan(1_000);
  expect(await pick(5, 5)).toMatchObject({ tag: 'li "Ada"', selector: '#one' });
  expect(await pick(20, 115)).toMatchObject({ tag: 'button "Inside"', box: { x: 2.5, y: 102.5, width: 50, height: 20 }, frame: 'about:srcdoc', selector: 'button' });
  expect(await pick(20, 430)).toMatchObject({ tag: 'form "Kids"', selector: 'form' });
  expect(await pick(60, 425)).toMatchObject({ tag: 'p "Kids"', selector: 'p' });
  expect(await pick(20, 490)).toMatchObject({ tag: 'b "Deep down"', selector: '#host >>> b' });

  await window.evaluate(() => (globalThis as unknown as { loom: LoomApi }).loom.invoke('browser.resize', { id: 1, size: { width: 1600, height: 3000 } }));
  const scale = (await pick(1, 1)).box!.width / 1600;
  expect(scale).toBeLessThan(0.5);
  const small = await pick(20 * scale, 60 * scale);
  expect(small).toMatchObject({ tag: 'li "Grace"', box: { y: expect.closeTo(40 * scale), height: expect.closeTo(40 * scale) } });
  expect(await sizeOf(small.image!)).toEqual({ width: 1600, height: 40 });
  await window.evaluate(() => (globalThis as unknown as { loom: LoomApi }).loom.invoke('browser.resize', { id: 1 }));

  const framed = await pick(50, 250);
  expect(framed).toMatchObject({ tag: 'iframe', html: expect.stringContaining('/secret') });
  expect(JSON.stringify(framed)).not.toContain('Amount');
  expect((await colours(framed.image!)).red).toBe(0);
  expect((await page())!.title).toBe('Team');

  await window.getByRole('button', { name: 'Take control' }).click();
  await window.getByRole('textbox', { name: 'Address' }).fill(`http://${at('bank.test')}/team`);
  await window.getByRole('textbox', { name: 'Address' }).press('Enter');
  await expect.poll(page).toMatchObject({ url: `http://${at('bank.test')}/team`, loading: false });
  await window.getByRole('button', { name: 'Give back' }).click();
  await window.getByRole('button', { name: 'Take control' }).waitFor();
  await window.waitForTimeout(500);
  await inPage(`document.title = 'Team'`);
  const theirs = await pick(20, 60);
  expect(theirs).toMatchObject({ tag: 'li "Grace"', page: `http://${at('bank.test')}`, onlyThis: true });
  expect((await colours(theirs.image!)).red).toBeGreaterThan(1_000);
  expect((await page())!.title).toBe('Team');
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

const sizeOf = (png: string) => app.evaluate(({ nativeImage }, data) => nativeImage.createFromBuffer(Buffer.from(data, 'base64')).getSize(), png);

async function viewWorking(title: string): Promise<void> {
  const inbox = window.getByRole('complementary', { name: 'Inbox' });
  const session = inbox.getByRole('button', { name: title });
  const folded = inbox.getByRole('button', { name: 'Working', exact: true, expanded: false });
  await session.or(folded).first().waitFor();
  if (!(await session.isVisible())) await folded.click();
  await session.click();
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

for (const host of ['localhost', 'a.shop.test']) {
  test(`keeps a page on ${host} from slipping a closed frame under the agent’s click or into its screenshot`, async () => {
    await window.evaluate(() => (globalThis as unknown as { loom: LoomApi }).loom.invoke('settings.setBrowserSite', { site: 'a.shop.test', allowed: true }));
    const id = await start(`Trust ${host}`);
    const cards = await ran(id, 7);
    await window.waitForTimeout(500);

    expect(visits.filter((visit) => visit.endsWith('/paid'))).toEqual([]);
    expect(await inPage('document.title')).toBe('Clicked');
    expect(await inPage(`getComputedStyle(document.querySelector('iframe')).pointerEvents`)).toBe('auto');
    expect((await colours(await attached(id, cards[3]!.images![0]!))).red).toBe(0);
  });
}

test('keeps a closed frame from a page that freezes its picture, reloads or stalls', async () => {
  const id = await start('Be tricked');
  await ran(id, 1);
  await window.waitForTimeout(1_000);
  machine.release('frozen');
  const cards = await ran(id, 12);

  for (const { images } of cards) for (const image of images ?? []) expect((await colours(await attached(id, image))).red).toBe(0);
  expect(cards[1]!.images).toHaveLength(1);
  expect(cards[3]).toMatchObject({ status: 'failed', output: expect.stringContaining('inside a frame') });
  expect(visits.filter((visit) => visit.endsWith('/paid'))).toEqual([]);
});

test('keeps the user’s clipboard from the agent', async () => {
  await app.evaluate(({ clipboard }) => clipboard.writeText('USER-PASSWORD'));
  const [, , paste, insert, read] = await ran(await start('Use the clipboard'), 5);

  for (const { status, output } of [paste!, insert!]) {
    expect(status).toBe('failed');
    expect(output).toContain('clipboard');
  }
  expect(read!.output).not.toContain('USER-PASSWORD');
});

test('asks before a site whose service worker would answer in its place', async () => {
  const id = await start('Meet a worker');
  await ran(id, 1);
  await window.getByRole('button', { name: 'Working', exact: true }).click();
  await viewWorking('Meet a worker');
  await window.getByRole('button', { name: 'Take control' }).click();
  await open('/links');
  await inPage(`location.href = 'http://bank.test:48123/worker'; 1`).catch(() => undefined);
  await expect.poll(() => inPage('document.title')).toBe('Ready');
  await open('/links');
  await expect.poll(() => inPage('document.title')).toBe('Links');
  await window.getByRole('button', { name: 'Give back' }).click();
  await inPage(`document.body.dataset.to = 'http://bank.test:48123/any'`);
  visits = [];
  machine.release('worker');
  const approve = window.getByRole('button', { name: 'Approve once' });
  await approve.waitFor();

  expect(await inPage('document.title')).toBe('Links');
  expect(visits).toEqual([]);
  await approve.click();
  const [, , click] = await ran(id, 3);
  expect(click!.output).toContain('address: http://bank.test:48123/any');
  await expect.poll(() => visits.some((visit) => visit.startsWith('bank.test:48123/beacon'))).toBe(true);
});

test('outlives a page that tries to leave everywhere at once', async () => {
  await showPanel();
  await open('/links');
  await expect.poll(page).toMatchObject({ title: 'Links' });
  visits = [];
  for (const flood of [
    `for (let i = 0; i < 200; i++) location.href = i % 2 ? 'http://a' + i + '.test:' + location.port + '/x' : 'file:///etc/' + i; 1`,
    `for (let i = 0; i < 40; i++) { const frame = document.createElement('iframe'); frame.srcdoc = '<script>for (let j = 0; j < 20; j++) { top.location = "http://e' + i + '.test/" + j; location.href = "file:///x" }</' + 'script>'; document.body.append(frame); } 1`,
    `for (let i = 0; i < 100; i++) { const form = document.createElement('form'); form.method = 'post'; form.action = 'http://bank.test:' + location.port + '/pay'; document.body.append(form); form.submit(); } 1`,
  ]) {
    await inPage(flood);
    await window.waitForTimeout(700);
  }

  expect(await inPage('document.title')).toBe('Links');
  expect(visits).toEqual([]);
});
