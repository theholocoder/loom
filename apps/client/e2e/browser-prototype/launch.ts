import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
// @ts-expect-error TS5097: the project doesn't set allowImportingTsExtensions.
import { Machine } from '../../test/seam-a/machine.ts';
// @ts-expect-error TS5097: the project doesn't set allowImportingTsExtensions.
import { git, opencodeScript, write } from '../sandbox.ts';

const here = import.meta.dirname;
const electron = createRequire(import.meta.url)('electron') as unknown as string;
const drivePort = Number(process.env.LOOM_BROWSER_PROTOTYPE_DRIVE_PORT ?? 0);

const page = readFileSync(join(here, 'page.html'));
const requests: { url: string; cookie: string | undefined; agent: string | undefined }[] = [];
const site = createServer((req, res) => {
  requests.push({ url: req.url!, cookie: req.headers.cookie, agent: req.headers['user-agent'] });
  if (req.url === '/download') res.setHeader('content-disposition', 'attachment; filename="report.txt"');
  else res.setHeader('content-type', 'text/html; charset=utf-8');
  if (req.url === '/to-file') res.writeHead(302, { location: 'file:///etc/passwd' });
  res.end(req.url === '/popup' ? '<h1>Popup</h1>' : page);
});
await new Promise<void>((ready) => site.listen(0, '127.0.0.1', ready));
const url = `http://localhost:${(site.address() as { port: number }).port}/`;

const machine = new Machine();
machine.installOpencode(opencodeScript({ turns: [{ chunks: ['Open the Browser Panel to see the page.'], used: 1000, cost: 0 }] } as never));
const repo = machine.gitRepo('web-frontend');
write(join(repo, 'README.md'), '# Web\n');
git(repo, 'add', '.');
git(repo, 'commit', '-qm', 'Initial commit');
write(join(repo, 'README.md'), '# Web frontend\n');

const profile = mkdtempSync(join(tmpdir(), 'loom-browser-prototype-'));
const env: NodeJS.ProcessEnv = { ...machine.bridgeEnv(), LOOM_USER_DATA_DIR: profile, XDG_STATE_HOME: join(profile, 'state'), LOOM_BROWSER_PROTOTYPE: '1', LOOM_BROWSER_PROTOTYPE_URL: url };
delete env.ELECTRON_RUN_AS_NODE;
const app = spawn(electron, ['-r', join(here, 'harness.cjs'), resolve(here, '../..'), ...(process.env.LOOM_BROWSER_PROTOTYPE_FLAGS?.split(' ').filter(Boolean) ?? [])], { env, stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });

let nextId = 1;
const waiting = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
app.on('message', ({ id, result, error }: { id: number; result?: unknown; error?: string }) => {
  if (error) waiting.get(id)?.reject(new Error(error));
  else waiting.get(id)?.resolve(result);
  waiting.delete(id);
});
const inMain = (code: string) =>
  new Promise<unknown>((resolve, reject) => {
    const id = nextId++;
    waiting.set(id, { resolve, reject });
    app.send({ id, code });
  });

app.on('exit', (code, signal) => {
  console.log(`Loom exited: ${code ?? signal}`);
  site.close();
  rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  rmSync(machine.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  process.exit(0);
});
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => (app.kill(), setTimeout(() => app.kill('SIGKILL'), 3_000).unref()));

for (;;) {
  const up = await Promise.race([inMain('return !!win && !win.webContents.isLoading()').catch(() => false), new Promise((r) => setTimeout(r, 1000, false))]);
  if (up) break;
  await new Promise((r) => setTimeout(r, 200));
}
await inMain(`return loom(\`
  const loom = window.loom;
  await new Promise((resolve) => loom.subscribe('environments', (list) => list.some((e) => e.agents?.some((a) => a.state === 'ready')) && resolve()));
  const project = await loom.invoke('projects.link', { path: ${JSON.stringify(repo)} });
  for (const prompt of ['Second session', 'Show me the page']) {
    const { id } = await loom.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt });
    await loom.invoke('sessions.setPanels', { id, panels: { side: { panels: ['browser', 'changes'], shown: 'browser', open: true }, dock: { panels: [], shown: null, open: false } } });
  }
  for (let i = 0; i < 50; i++) {
    const card = [...document.querySelectorAll('#inbox button')].find((b) => b.textContent.includes('Show me the page') || b.getAttribute('aria-label')?.includes('Show me the page'));
    if (card) return card.click();
    await new Promise((r) => setTimeout(r, 100));
  }
\`)`);
console.log(`Loom is ready, with a throwaway profile in ${profile}. The test page is at ${url}. Close the window to stop. Press Enter here to have the agent use the page 3 seconds later.`);
process.stdin.on('data', () => {
  setTimeout(() => void inMain('return proto.demo(2)').then((said) => console.log((said as string[]).join('\n')), console.error), 3_000);
});
if ('unref' in process.stdin) process.stdin.unref();

if (drivePort) {
  createServer(async (req, res) => {
    if (req.method !== 'POST') return void res.end(JSON.stringify(requests));
    let code = '';
    for await (const chunk of req) code += String(chunk);
    await inMain(code).then(
      (result) => res.end(JSON.stringify(result, null, 1) + '\n'),
      (error: Error) => res.end(`${error.stack}\n`),
    );
  }).listen(drivePort, '127.0.0.1', () => console.log(`drive ready on ${drivePort}`));
}
