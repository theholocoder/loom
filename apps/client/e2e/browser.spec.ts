import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import type { EnvironmentStatus, LoomApi } from '../src/shared/api';
import type { BrowserPage } from '../src/shared/browser';
import { Machine } from '../test/seam-a/machine';

const appDir = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const args = [...(process.env.CI && process.platform === 'linux' ? ['--no-sandbox'] : []), ...(process.env.LOOM_SMOKE_HEADLESS ? ['--ozone-platform=headless'] : []), appDir];

const SHOP = `<!doctype html><title>Shop</title><h1>Shop</h1>
<label>Name <input></label><button>Add</button><ul></ul>
<script>
  document.querySelector('button').onclick = () => {
    const item = document.createElement('li');
    item.textContent = document.querySelector('input').value;
    document.querySelector('ul').append(item);
  };
</script>`;

const PAGES: Record<string, string> = {
  '/': SHOP,
  '/closes': '<title>Closes</title><script>if (!localStorage.closed) setTimeout(() => window.close(), 300, (localStorage.closed = 1))</script>',
};

let userDataDir: string;
let machine: Machine;
let server: Server;
let address: string;
let app: ElectronApplication;
let window: Page;

test.beforeEach(async () => {
  userDataDir = mkdtempSync(join(tmpdir(), 'loom-browser-'));
  machine = new Machine();
  machine.installOpencode({ version: 'opencode v2.1.4', integrations: [{ id: 'anthropic', name: 'Anthropic', connections: [{ type: 'api' }] }], acp: { turns: [{ chunks: ['Done'] }] } });
  server = createServer(({ url = '/' }, response) => {
    if (url === '/to-a-file') return response.writeHead(302, { location: 'file:///etc/hostname' }).end();
    response.writeHead(200, { 'content-type': 'text/html' }).end(PAGES[url] ?? '');
  });
  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
  address = `http://localhost:${(server.address() as AddressInfo).port}`;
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
  await window.getByRole('button', { name: 'Show the Side area' }).click();
  await window.getByRole('button', { name: 'Add a Panel to the Side area' }).click();
  await window.getByRole('menuitem', { name: 'Browser' }).click();
});

test.afterEach(async () => {
  await app?.close();
  server?.close();
  for (const folder of [userDataDir, machine.dir]) rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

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
    const own = webContents.getAllWebContents().find((contents) => contents.session !== session.defaultSession);
    return own!.executeJavaScript(code) as Promise<never>;
  }, script) as Promise<T>;

test('shows a local page, out of reach of Loom and of the machine', async () => {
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
