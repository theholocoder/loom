import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';
import electronBinary from 'electron';
import clientPackage from '../package.json' with { type: 'json' };
import type { EnvironmentStatus, LoomApi } from '../src/shared/api';
import { Machine } from '../test/seam-a/machine';

// resolve() drops the trailing separator: on Windows a quoted "…\client\"
// escapes its closing quote and Electron gets a broken app path.
const appDir = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
// GitHub's Linux runners don't allow Chromium's sandbox.
const args = [
  ...(process.env.CI && process.platform === 'linux' ? ['--no-sandbox'] : []),
  // Lets the smoke tests run with no display server at all.
  ...(process.env.LOOM_SMOKE_HEADLESS ? ['--ozone-platform=headless'] : []),
  appDir,
];

let userDataDir: string;
let app: ElectronApplication | undefined;
let appOutput: string[] = [];

test.beforeEach(() => {
  userDataDir = mkdtempSync(join(tmpdir(), 'loom-smoke-'));
});

test.afterEach(async ({}, testInfo) => {
  if (testInfo.status !== testInfo.expectedStatus && appOutput.length) {
    await testInfo.attach('app output', { body: appOutput.join(''), contentType: 'text/plain' });
    console.log(`--- app output (${testInfo.title}) ---\n${appOutput.join('')}`);
  }
  appOutput = [];
  await app?.close();
  app = undefined;
  // Windows can hold the profile's files briefly after the app exits.
  rmSync(userDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const COLD_LAUNCH_TIMEOUT = 20_000;

async function launch(env: NodeJS.ProcessEnv = process.env) {
  app = await electron.launch({ args, env: { ...env, LOOM_USER_DATA_DIR: userDataDir } });
  app.process().stdout?.on('data', (chunk) => appOutput.push(String(chunk)));
  app.process().stderr?.on('data', (chunk) => appOutput.push(String(chunk)));
  const window = await app.firstWindow({ timeout: COLD_LAUNCH_TIMEOUT });
  // Headless windows start at 1x1, where nothing counts as visible.
  if (process.env.LOOM_SMOKE_HEADLESS) await window.setViewportSize({ width: 1400, height: 900 });
  await expect(window.getByRole('complementary', { name: 'Inbox' })).toBeVisible({ timeout: COLD_LAUNCH_TIMEOUT });
  return window;
}

test('launches into the three-pane window and connects the native Environment', async () => {
  const window = await launch();
  await expect(window.getByRole('main', { name: 'Session' })).toBeVisible();
  await expect(window.getByRole('button', { name: /Side area/ })).toHaveCount(0);
  await expect(window.getByRole('complementary', { name: 'Side area' })).toHaveCount(0);

  await window.getByRole('button', { name: 'Settings', exact: true }).click();
  await window.getByRole('navigation', { name: 'Settings sections' }).getByRole('link', { name: 'Environments' }).click();
  const native = window.getByRole('row', { name: /Native/ });
  await expect(native.getByText('connected')).toBeVisible();
  await expect(native.getByText(`loom-bridge ${clientPackage.version}`)).toBeVisible();
});

test('a second launch exits and leaves the first window in place', async () => {
  const window = await launch();

  const second = spawn(electronBinary as unknown as string, args, {
    env: { ...process.env, LOOM_USER_DATA_DIR: userDataDir },
    stdio: 'ignore',
  });
  const exitCode = await new Promise<number | null>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('the second instance kept running')), 20_000);
    second.on('exit', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });

  expect(exitCode).toBe(0);
  expect(await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
});

test("a command's answer never reaches the window before what main published while running it", async () => {
  const window = await launch();
  const overtaken = await window.evaluate(async () => {
    const loom = (globalThis as unknown as { loom: LoomApi }).loom;
    let seen: string | undefined;
    const stop = loom.subscribe('settings', (settings) => (seen = settings.theme));
    let overtakenCount = 0;
    for (let i = 0; i < 200; i++) {
      const theme = i % 2 ? 'paper' : 'midnight';
      await loom.invoke('settings.set', { theme });
      if (seen !== theme) overtakenCount++;
    }
    stop();
    return overtakenCount;
  });
  expect(overtaken).toBe(0);
});

test('a reloaded window hears only the topics it subscribed to itself', async () => {
  const window = await launch();
  await window.evaluate(() => {
    const loom = (globalThis as unknown as { loom: LoomApi }).loom;
    for (let i = 0; i < 300; i++) loom.subscribe('settings', () => {});
  });
  await window.reload();
  const strays = await window.evaluate(async () => {
    const loom = (globalThis as unknown as { loom: LoomApi }).loom;
    let strayCount = 0;
    const stops = Array.from({ length: 300 }, () =>
      loom.subscribe('environments', (environments) => {
        if (!Array.isArray(environments)) strayCount++;
      }),
    );
    await loom.invoke('settings.set', { theme: 'paper' });
    await loom.invoke('settings.set', { theme: 'midnight' });
    stops.forEach((stop) => stop());
    return strayCount;
  });
  expect(strays).toBe(0);
});

test('the window has no menu bar, and only macOS keeps an application menu', async () => {
  const window = await launch();
  const menu = await app!.evaluate(({ Menu, BrowserWindow }) => ({
    items: Menu.getApplicationMenu()?.items.map((item) => item.role ?? item.label) ?? null,
    barShown: BrowserWindow.getAllWindows()[0]!.isMenuBarVisible(),
  }));
  // macOS's menu sits in its own bar at the top of the screen, never in the window.
  if (process.platform === 'darwin') expect(menu.items).not.toBeNull();
  else expect(menu).toEqual({ items: null, barShown: false });
});

test('the composer pickers open inside the window, themed', async () => {
  const repo = join(userDataDir, 'picker-repo');
  mkdirSync(repo);
  const git = (...gitArgs: string[]) => execFileSync('git', gitArgs, { cwd: repo, stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'README.md'), 'hi\n');
  git('add', '.');
  git('-c', 'user.name=Loom', '-c', 'user.email=loom@example.invalid', 'commit', '-qm', 'init');

  const window = await launch();
  await app!.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [path] })) as typeof dialog.showOpenDialog;
  }, repo);
  await window.getByRole('button', { name: 'More ways to start' }).click();
  await window.getByRole('menuitem', { name: 'Add a Project…' }).click();
  await expect(window.getByRole('navigation', { name: 'Projects' }).getByRole('button', { name: /picker-repo/ })).toBeVisible();
  await window.getByRole('complementary', { name: 'Inbox' }).getByRole('button', { name: 'New Session', exact: true }).click();
  const pane = window.getByRole('main', { name: 'New Session' });
  await expect(pane.getByRole('button', { name: 'Project' })).toContainText('picker-repo');

  await pane.getByRole('radio', { name: 'Checkout (main)' }).waitFor();
  const card = pane.locator('.new-session-card');
  const steady = await card.boundingBox();
  await pane.getByRole('radio', { name: 'Checkout (main)' }).click();
  expect(await card.boundingBox()).toEqual(steady);
  await pane.getByRole('radio', { name: 'New worktree' }).click();
  expect(await card.boundingBox()).toEqual(steady);
  await pane.getByRole('textbox', { name: 'Prompt' }).click();
  await window.keyboard.type('@');
  await expect(pane.getByRole('listbox', { name: 'Files and Subagents' })).toBeVisible();
  expect(await card.boundingBox()).toEqual(steady);
  await window.keyboard.press('Backspace');

  const size = await window.evaluate(() => ({ width: globalThis.innerWidth, height: globalThis.innerHeight }));
  await window.setViewportSize({ width: 720, height: 480 });
  await expect.poll(async () => (await pane.getByRole('radio', { name: 'Checkout (main)' }).boundingBox())!.width).toBeGreaterThan(55);
  await pane.getByLabel('Attach files or images').setInputFiles(['a', 'b', 'c'].map((name) => ({ name: `${name}.txt`, mimeType: 'text/plain', buffer: Buffer.from(name) })));
  for (let line = 0; line < 14; line++) await window.keyboard.press('Shift+Enter');
  const send = (await pane.getByRole('button', { name: 'Send' }).boundingBox())!;
  expect(send.y + send.height).toBeLessThanOrEqual(480);
  await pane.getByRole('button', { name: 'Discard draft' }).click();
  await window.setViewportSize(size);
  await window.getByRole('complementary', { name: 'Inbox' }).getByRole('button', { name: 'New Session', exact: true }).click();

  await pane.getByRole('button', { name: 'Approvals' }).click();
  const listbox = window.getByRole('listbox', { name: 'Approvals' });
  await expect(listbox).toBeVisible();
  await expect(listbox).toHaveClass(/popover/);
  const box = (await listbox.boundingBox())!;
  const viewport = await window.evaluate(() => ({ width: globalThis.innerWidth, height: globalThis.innerHeight }));
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
  const [background, panel2] = await listbox.evaluate((el) => [getComputedStyle(el).backgroundColor, getComputedStyle(document.documentElement).getPropertyValue('--panel2').trim()]);
  expect(background).not.toBe('rgba(0, 0, 0, 0)');
  expect(panel2).not.toBe('');

  const dir = process.env.LOOM_SMOKE_SCREENSHOT_DIR;
  if (dir) {
    mkdirSync(dir, { recursive: true });
    await window.screenshot({ path: join(dir, 'picker-open.png') });
  }
  await window.keyboard.press('Escape');
  await expect(listbox).toBeHidden();
  if (dir) {
    for (const theme of ['midnight', 'paper']) {
      await window.evaluate((name) => document.documentElement.setAttribute('data-theme', name), theme);
      await window.screenshot({ path: join(dir, `composer-${theme}.png`) });
    }
  }
});

function luminance(color: string): number {
  const [r = 0, g = 0, b = 0] = (color.match(/[\d.]+/g) ?? []).map(Number);
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

test('the Settings dropdowns take on the theme', async () => {
  const window = await launch();
  await window.getByRole('button', { name: 'Settings', exact: true }).click();
  await window.getByRole('navigation', { name: 'Settings sections' }).getByRole('link', { name: 'Appearance' }).click();
  const themes = window.getByRole('radiogroup', { name: 'Theme' });
  const dropdown = window.getByRole('button', { name: 'UI font' });

  const dir = process.env.LOOM_SMOKE_SCREENSHOT_DIR;
  if (dir) mkdirSync(dir, { recursive: true });
  for (const [label, scheme] of [
    ['Midnight', 'dark'],
    ['Paper', 'light'],
    ['Nord', 'dark'],
    ['Mocha', 'dark'],
    ['Daylight', 'light'],
  ] as const) {
    await themes.getByText(label, { exact: true }).click();
    await expect(window.locator('html')).toHaveAttribute('data-theme', label.toLowerCase());
    await expect(themes.getByRole('radio', { name: label })).toBeChecked();

    const field = await dropdown.evaluate((element) => {
      const style = getComputedStyle(element);
      return { border: style.borderTopWidth, borderColor: style.borderTopColor, background: style.backgroundColor, cursor: style.cursor, chevron: !!element.querySelector('svg.chev') };
    });
    expect(field.cursor).toBe('pointer');
    expect(field.chevron).toBe(true);
    expect(field.border !== '0px' && field.borderColor !== 'rgba(0, 0, 0, 0)' || field.background !== 'rgba(0, 0, 0, 0)').toBe(true);
    if (dir) await window.screenshot({ path: join(dir, `settings-${label.toLowerCase()}.png`) });

    await dropdown.click();
    const listbox = window.getByRole('listbox', { name: 'UI font' });
    await expect(listbox).toBeVisible();
    await expect(listbox).toBeInViewport({ ratio: 1 });
    const look = await listbox.evaluate((element) => {
      const style = getComputedStyle(element);
      return { background: style.backgroundColor, color: style.color, scheme: getComputedStyle(document.documentElement).colorScheme };
    });
    expect(look.background).not.toBe(look.color);
    expect(look.scheme).toBe(scheme);
    if (scheme === 'dark') expect(luminance(look.background)).toBeLessThan(0.3);
    else expect(luminance(look.background)).toBeGreaterThan(0.7);
    expect(Math.abs(luminance(look.background) - luminance(look.color))).toBeGreaterThan(0.4);

    await window.keyboard.press('Escape');
    await expect(listbox).toBeHidden();
  }
});

test('closing the window with a Working Session asks first, and quitting stops its agent', async () => {
  const machine = new Machine();
  let agent: number | undefined;
  try {
    machine.installOpencode({
      version: 'opencode v2.1.4',
      integrations: [{ id: 'anthropic', name: 'Anthropic', connections: [{ type: 'api' }] }],
      acp: { turns: [{ chunks: ['On it'], hold: 'never' }] },
    });
    const checkout = machine.gitRepo('billing-api');
    const window = await launch(machine.bridgeEnv());
    await window.evaluate(
      () =>
        new Promise<void>((resolve) => {
          const loom = (globalThis as unknown as { loom: LoomApi }).loom;
          loom.subscribe('environments', (envs: EnvironmentStatus[]) => {
            if (envs.find((e) => e.id === 'native')?.agents?.some((a) => a.state === 'ready')) resolve();
          });
        }),
    );
    await window.evaluate(async (path) => {
      const loom = (globalThis as unknown as { loom: LoomApi }).loom;
      const project = await loom.invoke('projects.link', { path });
      await loom.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Fix the build' });
    }, checkout);
    await expect.poll(() => machine.acpMessages().some((m) => m.message.method === 'session/prompt')).toBe(true);
    const pid = machine.acpMessages()[0]!.pid;
    agent = pid;

    await app!.evaluate(({ dialog }) => {
      const answers = [1, 0];
      const asked: string[] = [];
      (globalThis as { asked?: string[] }).asked = asked;
      dialog.showMessageBox = (async (_window: unknown, options: Electron.MessageBoxOptions) => {
        asked.push(options.message);
        return { response: answers.shift() ?? 1, checkboxChecked: false };
      }) as typeof dialog.showMessageBox;
    });
    const closeWindow = () => app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
    const asked = () => app!.evaluate(() => (globalThis as { asked?: string[] }).asked);

    await closeWindow();
    await expect.poll(asked).toEqual(['1 Session is working: quit and stop it?']);
    expect(await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);

    const exited = new Promise<void>((resolve) => app!.process().once('exit', () => resolve()));
    await closeWindow();
    await exited;
    app = undefined;

    await expect.poll(() => running(pid), { timeout: 15_000 }).toBe(false);
  } finally {
    await app?.close();
    app = undefined;
    // Only ever the stand-in this test started, by its PID.
    if (agent !== undefined && running(agent)) process.kill(agent, 'SIGKILL');
    rmSync(machine.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('Ctrl+` opens a terminal in the dock, which takes what is typed, Ctrl+C included', async () => {
  test.skip(process.platform === 'win32', 'terminals need a Unix or WSL Environment');
  const machine = new Machine();
  try {
    machine.installOpencode({
      version: 'opencode v2.1.4',
      integrations: [{ id: 'anthropic', name: 'Anthropic', connections: [{ type: 'api' }] }],
      acp: { turns: [{ chunks: ['Done'] }] },
    });
    const checkout = machine.gitRepo('billing-api');
    const window = await launch(machine.bridgeEnv());
    await window.evaluate(
      () =>
        new Promise<void>((resolve) => {
          const loom = (globalThis as unknown as { loom: LoomApi }).loom;
          loom.subscribe('environments', (envs: EnvironmentStatus[]) => {
            if (envs.find((e) => e.id === 'native')?.agents?.some((a) => a.state === 'ready')) resolve();
          });
        }),
    );
    await window.evaluate(async (path) => {
      const loom = (globalThis as unknown as { loom: LoomApi }).loom;
      const project = await loom.invoke('projects.link', { path });
      await loom.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Fix the build' });
    }, checkout);
    await window.getByRole('complementary', { name: 'Inbox' }).getByRole('button', { name: 'Fix the build' }).click();

    await window.keyboard.press('Control+Backquote');
    const dock = window.getByRole('region', { name: 'Dock' });
    await expect(dock.getByRole('tab', { name: 'Terminal 1' })).toBeVisible();
    await expect(dock.locator('.xterm-helper-textarea')).toBeFocused();
    // What the terminal printed, as main has it: the screen may be a WebGL canvas.
    const printed = () =>
      window.evaluate(
        () =>
          new Promise<string>((resolve) => {
            const loom = (globalThis as unknown as { loom: LoomApi }).loom;
            const stopList = loom.subscribe(
              'terminals',
              (list) => {
                queueMicrotask(() => stopList());
                if (!list[0]) return resolve('');
                const stop = loom.subscribe('terminalOutput', ({ data }) => {
                  queueMicrotask(() => stop());
                  resolve(new TextDecoder().decode(data));
                }, { id: list[0].id });
              },
              { sessionId: 1 },
            );
          }),
      );

    await window.keyboard.type('echo "[$((6*7))]"');
    await window.keyboard.press('Enter');
    await expect.poll(printed).toContain('[42]');
    // Ctrl+C reaches the shell, not the menu's Copy: the read is interrupted, so
    // the next line runs rather than being read. (`read` is a builtin; the
    // test machine's PATH has no sleep.)
    await window.keyboard.type('read line');
    await window.keyboard.press('Enter');
    await window.keyboard.press('Control+c');
    await window.keyboard.type('echo "[af""ter]"');
    await window.keyboard.press('Enter');
    await expect.poll(printed, { timeout: 5_000 }).toContain('[after]');

    await window.keyboard.press('Control+Backquote');
    await expect(dock).toHaveCount(0);
    await window.keyboard.press('Control+Backquote');
    await expect(dock.getByRole('tab', { name: 'Terminal 1' })).toBeVisible();
    await expect(dock.getByRole('tab')).toHaveCount(1);
  } finally {
    await app?.close();
    app = undefined;
    rmSync(machine.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

async function renderPage(html: string) {
  const machine = new Machine();
  machine.installOpencode({
    version: 'opencode v2.1.4',
    integrations: [{ id: 'anthropic', name: 'Anthropic', connections: [{ type: 'api' }] }],
    acp: {
      turns: [
        {
          chunks: [
            { update: { sessionUpdate: 'tool_call', toolCallId: 'call_page', title: 'loom_render_html', kind: 'other', status: 'pending', rawInput: { title: 'A page', html } } },
            { update: { sessionUpdate: 'tool_call_update', toolCallId: 'call_page', status: 'completed' } },
            'There it is.',
          ],
        },
      ],
    },
  });
  const checkout = machine.gitRepo('billing-api');
  const window = await launch(machine.bridgeEnv());
  const title = await window.evaluate(async (path) => {
    const { loom } = globalThis as unknown as { loom: LoomApi };
    await new Promise<void>((resolve) => loom.subscribe('environments', (list: EnvironmentStatus[]) => list.some((e) => e.agents?.some((a) => a.state === 'ready')) && resolve()));
    const project = await loom.invoke('projects.link', { path });
    return (await loom.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Show me a page' })).title;
  }, checkout);
  await window.getByRole('complementary', { name: 'Inbox' }).getByRole('button', { name: new RegExp(title) }).first().click();
  const region = window.getByRole('region', { name: 'A page' });
  await expect(region).toBeVisible();
  return { window, region, page: region.frameLocator('iframe'), machine };
}

test('Changes shows whole rows in its tree, and shortens a path by its folders before its file name', async () => {
  test.skip(process.platform === 'win32', 'Sessions need a Unix or WSL Environment');
  const machine = new Machine();
  try {
    machine.installOpencode({
      version: 'opencode v2.1.4',
      integrations: [{ id: 'anthropic', name: 'Anthropic', connections: [{ type: 'api' }] }],
      acp: { turns: [{ chunks: ['Done'] }] },
    });
    const checkout = machine.gitRepo('billing-api');
    const git = (...gitArgs: string[]) => execFileSync('git', ['-c', 'user.name=Loom', '-c', 'user.email=loom@example.invalid', '-c', 'commit.gpgsign=false', ...gitArgs], { cwd: checkout, stdio: 'ignore' });
    const write = (path: string) => {
      mkdirSync(dirname(join(checkout, path)), { recursive: true });
      writeFileSync(join(checkout, path), `${path}\n`.repeat(5));
    };
    const deep = Array.from({ length: 30 }, (_, i) => `folder-${i}`).join('/');
    write('db/schema.sql');
    git('add', '.');
    git('commit', '-qm', 'Add the schema');
    mkdirSync(join(checkout, deep), { recursive: true });
    git('mv', 'db/schema.sql', `${deep}/moved.sql`);
    write(`${deep}/invoice.ts`);
    for (let i = 0; i < 40; i++) write(`many/file-${i}.ts`);
    for (let depth = 1; depth <= 40; depth++) write(`${'nested/'.repeat(depth)}beside.ts`);

    const window = await launch(machine.bridgeEnv());
    await window.evaluate(
      () =>
        new Promise<void>((resolve) => {
          const loom = (globalThis as unknown as { loom: LoomApi }).loom;
          loom.subscribe('environments', (envs: EnvironmentStatus[]) => {
            if (envs.find((e) => e.id === 'native')?.agents?.some((a) => a.state === 'ready')) resolve();
          });
        }),
    );
    await window.evaluate(async (path) => {
      const loom = (globalThis as unknown as { loom: LoomApi }).loom;
      const project = await loom.invoke('projects.link', { path });
      await loom.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Fix the build' });
    }, checkout);
    await window.getByRole('complementary', { name: 'Inbox' }).getByRole('button', { name: 'Fix the build' }).click();
    await window.getByRole('button', { name: /^Show changes/ }).click();

    const changes = window.getByRole('tabpanel', { name: 'Changes' });
    const cut = (part: string) => changes.getByRole('region', { name: new RegExp(`/${part}$`) }).locator('.path > span').evaluateAll((spans) => spans.filter((span) => span.scrollWidth > span.clientWidth).map((span) => span.textContent));
    await expect.poll(() => cut('invoice\\.ts')).toEqual([deep]);
    await expect.poll(() => cut('moved\\.sql')).toEqual([deep]);

    const rowsShown = () => window.getByRole('navigation', { name: 'Changed files' }).evaluate((tree) => tree.clientHeight / tree.querySelector('button')!.getBoundingClientRect().height);
    expect(await rowsShown()).toBe(8);
    await window.getByRole('button', { name: 'Review Changes' }).click();
    await expect.poll(rowsShown).toBeGreaterThan(8);
    expect(await rowsShown()).toBe(Math.round(await rowsShown()));
  } finally {
    await app?.close();
    app = undefined;
    rmSync(machine.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('a page the agent renders runs its script, in the theme, at its own height', async () => {
  const { window, region, page, machine } = await renderPage('<h1 id="said">Static</h1><div style="height:200px"></div><script>document.getElementById("said").textContent = "Live"</script>');
  try {
    await expect(page.getByRole('heading')).toHaveText('Live');
    const background = await page.locator('html').evaluate((html) => getComputedStyle(html).backgroundColor);
    expect(background).toBe(await window.evaluate(() => getComputedStyle(document.body).backgroundColor));
    await expect(async () => {
      const { height } = (await region.locator('iframe').boundingBox())!;
      expect(height).toBeGreaterThan(220);
      expect(height).toBeLessThan(320);
    }).toPass();
    await page.locator('div').evaluate((div) => (div.style.height = '520px'));
    await expect(async () => {
      expect((await region.locator('iframe').boundingBox())!.height).toBeGreaterThan(540);
      expect(await window.getByRole('log', { name: 'Conversation' }).evaluate((chat) => chat.scrollHeight - chat.scrollTop - chat.clientHeight)).toBeLessThan(2);
    }).toPass();
    await page.locator('div').evaluate((div) => (div.style.height = '200px'));

    await page.getByRole('heading').evaluate((heading) => (heading.textContent = 'Played with'));
    await window.getByRole('button', { name: 'Open large' }).click();
    const large = window.getByRole('dialog', { name: 'A page' });
    await expect(large).toBeVisible();
    const windowHeight = await window.evaluate(() => innerHeight);
    expect((await large.locator('iframe').boundingBox())!.height).toBeGreaterThan(windowHeight - 130);
    await expect(large.frameLocator('iframe').getByRole('heading')).toHaveText('Played with');
    await large.frameLocator('iframe').getByRole('heading').click();
    await large.frameLocator('iframe').locator('div').evaluate((div) => (div.style.height = '400px'));
    await window.waitForTimeout(300);
    await window.keyboard.press('Escape');
    await expect(large).toHaveCount(0);
    await expect(async () => {
      const { height } = (await region.locator('iframe').boundingBox())!;
      expect(height).toBeGreaterThan(420);
      expect(height).toBeLessThan(520);
    }).toPass({ timeout: 5000 });
    await expect(page.getByRole('heading')).toHaveText('Played with');

    await page.getByRole('heading').click();
    await window.keyboard.press('Control+k');
    await expect(window.getByRole('dialog')).toBeVisible();
  } finally {
    await app?.close();
    app = undefined;
    rmSync(machine.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('a page the agent renders cannot reach Loom, this machine, the camera or another address', async () => {
  let reached = 0;
  const server = createServer((socket) => {
    reached++;
    socket.destroy();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const hostile = `<p id="results"></p><a id="link" href="https://example.com/">Link</a><script>
    const other = 'loom-html://session-1-item-0-' + '0'.repeat(32) + '/';
    const tries = {
      parent: () => parent.document.title,
      top: () => top.loom.invoke('sessions.list'),
      loom: () => { if (!window.loom) throw new Error('none'); },
      node: () => require('fs'),
      storage: () => localStorage.length,
      cookies: () => document.cookie,
      https: () => fetch('https://127.0.0.1:${port}/', { mode: 'no-cors' }),
      http: () => fetch('http://127.0.0.1:${port}/', { mode: 'no-cors' }),
      image: () => new Promise((resolve, reject) => Object.assign(new Image(), { onload: resolve, onerror: reject, src: 'https://localhost:${port}/a.png' })),
      file: () => fetch('file:///etc/hosts'),
      other: () => fetch(other),
      camera: () => navigator.mediaDevices.getUserMedia({ video: true }),
      location: () => new Promise((resolve, reject) => navigator.geolocation.getCurrentPosition(resolve, reject)),
      clipboard: () => navigator.clipboard.readText(),
      popup: () => { if (!window.open('https://example.com/')) throw new Error('blocked'); },
      topNavigation: () => { top.location = 'https://example.com/'; },
    };
    Promise.all(Object.entries(tries).map(async ([name, run]) => { try { await run(); return name; } catch { return ''; } })).then((got) => {
      document.getElementById('results').textContent = 'Reached: ' + got.filter(Boolean).join(' ');
      new WebSocket('wss://127.0.0.1:${port}/');
    });
  </script>`;
  const { window, region, page, machine } = await renderPage(hostile);
  try {
    await app!.evaluate(({ shell }) => {
      shell.openExternal = async (url: string) => void ((globalThis as { openedOutside?: string }).openedOutside = url);
    });
    await expect(page.locator('#results')).toHaveText(/^Reached:\s*$/);
    await window.waitForTimeout(1000);
    await expect(page.locator('#results')).toHaveText(/^Reached:\s*$/);
    expect(await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
    expect(reached).toBe(0);

    await page.locator('#link').click();
    const asked = window.getByRole('alertdialog');
    await expect(asked).toContainText('https://example.com/');
    await asked.getByRole('button', { name: 'Cancel' }).click();
    await expect(region).toBeVisible();
    expect(await app!.evaluate(() => (globalThis as { openedOutside?: string }).openedOutside ?? null)).toBeNull();

    const addresses = await region.locator('iframe').evaluate((iframe) => [(iframe as HTMLIFrameElement).src.replace(/[0-9a-f]{32}/, '0'.repeat(32))]);
    const urls = [`https://127.0.0.1:${port}/`, 'https://example.com/', 'data:text/html,gone', ...addresses];
    for (const url of [...urls, ...urls]) {
      await app!.evaluate(({ BrowserWindow }, to) => {
        for (const frame of BrowserWindow.getAllWindows()[0]!.webContents.mainFrame.frames) void frame.executeJavaScript(`location.href = ${JSON.stringify(to)}`).catch(() => {});
      }, url);
    }
    await window.waitForTimeout(1000);
    expect(window.frames().some((frame) => /^https:|^data:/.test(frame.url()))).toBe(false);
    expect(reached).toBe(0);
    await expect(window.getByRole('complementary', { name: 'Inbox' })).toBeVisible();
  } finally {
    await app?.close();
    app = undefined;
    server.close();
    rmSync(machine.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('a page cannot take the keyboard, and any kind of link in it asks first', async () => {
  const { window, page, machine } = await renderPage(`<input id="field">
    <svg width="200" height="40"><a id="svg" href="https://example.com/svg"><text y="20">In a diagram</text></a></svg>
    <div id="host"></div>
    <p><a id="stopped" href="https://example.com/stopped" onclick="event.stopPropagation()">In a clickable row</a></p>
    <script>
      document.getElementById('host').attachShadow({ mode: 'open' }).innerHTML = '<a id="shadow" href="https://example.com/shadow">In a component</a>';
      addEventListener('message', ({ data }) => data === 'steal' && setInterval(() => {
        document.getElementById('field').focus();
        parent.postMessage({ loom: 'link', url: 'https://example.com/unasked' }, '*');
        parent.postMessage({ loom: 'key', key: 'k', code: 'KeyK', ctrlKey: true }, '*');
      }, 50));
    </script>`);
  try {
    const asked = window.getByRole('alertdialog');
    for (const [link, url] of [['#svg text', 'https://example.com/svg'], ['#shadow', 'https://example.com/shadow']] as const) {
      await page.locator(link).click();
      await expect(asked).toContainText(url);
      await asked.getByRole('button', { name: 'Cancel' }).click();
      await expect(page.locator('#field')).toBeVisible();
    }
    await page.locator('#stopped').click();
    await window.waitForTimeout(500);
    await expect(page.locator('#field')).toBeVisible();
    expect(await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);

    const composer = window.getByRole('textbox').last();
    await composer.click();
    await window.waitForTimeout(6000);
    await window.evaluate(() => document.querySelector('iframe')!.contentWindow!.postMessage('steal', '*'));
    await window.waitForTimeout(500);
    expect(await window.evaluate(() => document.activeElement?.tagName)).not.toBe('IFRAME');
    await window.keyboard.type('Still mine');
    await expect(page.locator('#field')).toHaveValue('');
    await window.evaluate(() => document.querySelector('iframe')!.focus());
    await window.waitForTimeout(500);
    await expect(asked).toHaveCount(0);
    await expect(window.getByRole('dialog')).toHaveCount(0);
  } finally {
    await app?.close();
    app = undefined;
    rmSync(machine.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('a page lines up with the text and shows whole, but one that grows with its frame scrolls', async () => {
  const { window, region, page, machine } = await renderPage('<h1>Long</h1><div style="height:1500px"></div>');
  const height = async () => (await region.locator('iframe').boundingBox())!.height;
  try {
    await expect.poll(height).toBeGreaterThan(1500);
    expect(await page.locator('html').evaluate((html) => html.scrollHeight - html.clientHeight)).toBe(0);
    const reply = (await window.getByText('There it is.').boundingBox())!;
    const heading = (await page.getByRole('heading').boundingBox())!;
    expect(Math.abs(heading.x - reply.x)).toBeLessThan(1);
    expect(heading.y - (await region.locator('iframe').boundingBox())!.y).toBeLessThan(1);

    await page.locator('div').evaluate((div) => (div.style.height = 'calc(100vh + 32px)'));
    await expect.poll(height).toBe(600);
    await window.waitForTimeout(500);
    expect(await height()).toBe(600);
  } finally {
    await app?.close();
    app = undefined;
    rmSync(machine.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('a page shows whole again once it settles', async () => {
  const { region, page, machine } = await renderPage('<div style="height:12000px"></div>');
  const height = async () => (await region.locator('iframe').boundingBox())!.height;
  try {
    await expect.poll(height).toBe(600);
    await page.locator('div').evaluate((div) => (div.style.height = '2000px'));
    await expect.poll(height).toBe(2000);

    await page.locator('div').evaluate(async (div) => {
      div.style.height = '300px';
      for (let grown = 300; grown < 1500; grown += 10) {
        await new Promise((resolve) => setTimeout(resolve, 5));
        div.style.height = `${grown + 10}px`;
      }
    });
    await expect.poll(height).toBe(1500);
  } finally {
    await app?.close();
    app = undefined;
    rmSync(machine.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('scrolling up over a page leaves the foot of the conversation, and its actions show under it', async () => {
  const { window, region, page, machine } = await renderPage('<div style="height:3000px"></div>');
  const chat = window.getByRole('log', { name: 'Conversation' });
  const below = () => chat.evaluate((view) => view.scrollHeight - view.scrollTop - view.clientHeight);
  try {
    await expect.poll(async () => (await region.locator('iframe').boundingBox())!.height).toBe(3000);
    await expect.poll(below).toBeLessThan(2);
    const actions = region.locator('.msg-actions');
    await expect(actions).toHaveCSS('opacity', '0');
    await actions.hover();
    await expect(actions).toHaveCSS('opacity', '1');

    const { x, y, width, height } = (await chat.boundingBox())!;
    await window.mouse.click(x + width / 2, y + height / 3);

    await window.mouse.wheel(0, -600);
    await expect.poll(below).toBeGreaterThan(500);
    await page.locator('div').evaluate((div) => (div.style.height = '3200px'));
    await expect.poll(async () => (await region.locator('iframe').boundingBox())!.height).toBe(3200);
    await window.waitForTimeout(300);
    expect(await below()).toBeGreaterThan(700);
  } finally {
    await app?.close();
    app = undefined;
    rmSync(machine.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('a page stuck in a loop leaves Loom working', async () => {
  const { window, machine } = await renderPage('<p>Stuck</p><script>setTimeout(() => { for (;;); }, 300)</script>');
  try {
    await window.waitForTimeout(1000);
    await window.getByRole('button', { name: 'Open large' }).click({ timeout: 5000 });
    await window.getByRole('dialog', { name: 'A page' }).getByRole('button', { name: 'Close' }).click({ timeout: 5000 });
  } finally {
    await app?.close();
    app = undefined;
    rmSync(machine.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
