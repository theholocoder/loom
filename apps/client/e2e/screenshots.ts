import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import type { CommandName, Commands, EnvironmentStatus, LoomApi, Session, TopicName, Topics } from '../src/shared/api';
import type { Theme } from '../src/shared/appearance';
import type { AcpTurn, ClaudeScript } from '../test/seam-a/machine.ts';
// @ts-expect-error TS5097: the project doesn't set allowImportingTsExtensions.
import { git, launchSandbox, opencodeScript, write, type Repos, type Sandbox } from './sandbox.ts';

type Chunk = NonNullable<AcpTurn['chunks']>[number];

const here = dirname(fileURLToPath(import.meta.url));
const target = resolve(process.env.LOOM_SCREENSHOTS_OUT ?? join(here, '../../../docs/screenshots'));
const themes: Record<'light' | 'dark', Theme> = { light: 'paper', dark: 'nord' };
const page = readFileSync(join(here, 'screenshots/page.html'), 'utf8');

const MODEL = 'claude-opus-5-5';
const claude = (turns: AcpTurn[]): ClaudeScript => ({
  version: '2.1.332',
  signedIn: true,
  billing: { subscriptionType: 'max' },
  acp: {
    models: [
      { value: 'opus', id: MODEL, name: 'Opus 5.5', efforts: ['low', 'medium', 'high', 'xhigh'] },
      { value: 'sonnet', id: 'claude-sonnet-5-5', name: 'Sonnet 5.5', efforts: ['low', 'medium', 'high'] },
    ],
    turns,
  },
});

const text = (value: string) => [{ type: 'content', content: { type: 'text', text: value } }];
const thought = (value: string): Chunk => ({ update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: value } } });
const claudeTool = (toolName: string) => ({ _meta: { claudeCode: { toolName } } });

function call(id: string, toolName: string, title: string, kind: string, rawInput: Record<string, unknown>, end: { status?: 'completed' | 'failed'; output?: string } = {}): Chunk[] {
  const path = rawInput.file_path;
  return [
    { update: { sessionUpdate: 'tool_call', toolCallId: id, title, kind, status: 'pending', rawInput, ...(typeof path === 'string' && { locations: [{ path }] }), ...claudeTool(toolName) } },
    { update: { sessionUpdate: 'tool_call_update', toolCallId: id, status: end.status ?? 'completed', ...(end.output && { content: text(end.output) }) } },
  ];
}

const read = (id: string, path: string, output = '…') => call(id, 'Read', `Read ${path}`, 'read', { file_path: path }, { output });
const edit = (id: string, path: string) => call(id, 'Edit', `Edit ${path}`, 'edit', { file_path: path }, { output: 'Edit applied.' });
const bash = (id: string, command: string, end: { status?: 'completed' | 'failed'; output?: string } = {}) => call(id, 'Bash', command, 'execute', { command }, end);

function limits(): Chunk {
  const now = Date.now() / 1000;
  const window = (used: number, inSeconds: number) => ({ utilization: used, resetsAt: Math.round(now + inSeconds) });
  return {
    update: {
      sessionUpdate: 'usage_update',
      used: 84_000,
      size: 200_000,
      _meta: {
        '_claude/rateLimit': {
          status: 'allowed',
          rateLimitType: 'five_hour',
          utilization: 0.41,
          unifiedWindows: { five_hour: window(0.41, 2.25 * 3600), seven_day: window(0.28, 3.5 * 86_400) },
        },
      },
    },
  };
}

const changesTurn: AcpTurn = {
  chunks: [
    thought('Rounding the sum lets the half-cents of each line add up.'),
    'Let me reproduce it first.\n\n',
    ...read('a1', 'src/cart/total.ts', 'export function cartTotal(lines: CartLine[]): number {'),
    ...read('a2', 'src/cart/total.test.ts', "it('sums the lines', () => {"),
    ...edit('a3', 'src/cart/total.test.ts'),
    ...bash('a4', 'pnpm vitest run src/cart', { status: 'failed', output: 'FAIL src/cart/total.test.ts\n  ✕ rounds each line once\n\nExpected: 1018\nReceived: 1019' }),
    ...edit('a5', 'src/cart/total.ts'),
    ...bash('a6', 'pnpm vitest run src/cart', { output: '✓ src/cart/total.test.ts (2 tests)' }),
    [
      '## Fixed',
      '',
      'The total rounded **the sum** of the discounted lines, so the half-cents of each line added up into an extra cent. It now rounds **each line once**, then sums them, which is how the invoice shows them.',
      '',
      '```ts',
      'export function cartTotal(lines: CartLine[]): number {',
      '  return lines.reduce((sum, line) => sum + lineTotal(line), 0);',
      '}',
      '```',
      '',
      '| Cart | Before | After |',
      '|---|---|---|',
      '| 3 × 3.33 at 15 % off, 1 × 1.99 at 15 % off | 10.19 | 10.18 |',
      '| 2 × 1.00 | 2.00 | 2.00 |',
      '',
      '- [x] A test for the failing cart',
      '- [x] `pnpm vitest run src/cart` passes',
      '- [ ] The invoice PDF uses its own rounding: worth a look',
    ].join('\n'),
    limits(),
  ],
  tokens: { inputTokens: 26_000, outputTokens: 2_100, cachedReadTokens: 61_000 },
};

const approvalTurn: AcpTurn = {
  chunks: [
    thought('Retries loop forever because MAX_RETRIES is Infinity. The shared queue config caps them too.'),
    'Retries never stop: `MAX_RETRIES` is `Infinity`. I capped it at 5 with an exponential backoff, and the shared queue needs the same cap.\n\n',
    ...read('b1', 'src/webhooks/retry.ts', 'export const MAX_RETRIES = Infinity;'),
    ...edit('b2', 'src/webhooks/retry.ts'),
    {
      permission: {
        toolCallId: 'b3',
        name: 'Bash',
        title: 'redis-cli -h queue.internal CONFIG SET webhook-retries 5',
        kind: 'execute',
        locations: [],
        rawInput: { command: 'redis-cli -h queue.internal CONFIG SET webhook-retries 5', description: 'Cap retries on the shared queue' },
        ...claudeTool('Bash'),
      },
    },
    'Done.',
  ],
  tokens: { inputTokens: 18_000, outputTokens: 1_200, cachedReadTokens: 40_000 },
};

const mergeRequestTurn: AcpTurn = {
  chunks: [
    thought('The invoice formatter hard-codes the euro sign.'),
    ...read('d1', 'src/invoices/show.ts', 'export function showInvoice(invoice: Invoice, account: Account): string {'),
    ...edit('d2', 'src/currency.ts'),
    ...edit('d3', 'src/invoices/show.ts'),
    ...bash('d4', 'pnpm vitest run src/invoices', { output: '✓ src/invoices/show.test.ts (3 tests)' }),
    ...bash('d5', 'git push -u origin HEAD && gh pr create --fill', { output: 'https://github.com/acme/billing-api/pull/40' }),
    [
      '## Fixed',
      '',
      "`showInvoice` wrote a euro sign in front of **every** amount. Invoices now use the account's **billing currency**, with EUR as the fallback:",
      '',
      '```ts',
      'export function currencyFor(account: { billingCurrency?: string }): string {',
      '  return account.billingCurrency ?? FALLBACK_CURRENCY;',
      '}',
      '```',
      '',
      '| Account billed in | Before | After |',
      '|---|---|---|',
      '| USD | €120.00 | 120.00 USD |',
      '| No currency set | €45.00 | 45.00 EUR |',
      '',
      'I pushed the branch and opened **#40**.',
    ].join('\n'),
    limits(),
  ],
  tokens: { inputTokens: 22_000, outputTokens: 1_500, cachedReadTokens: 50_000 },
};

const questionTurn: AcpTurn = {
  chunks: [
    'The app already reads `prefers-color-scheme`, so the toggle only has to override it.\n\n',
    ...read('c1', 'src/App.tsx', 'export function App() {'),
    {
      elicit: {
        message: 'Where should the dark mode toggle live?',
        requestedSchema: { type: 'object', properties: { place: { type: 'string', title: 'Place', enum: ['In the header', 'In the settings page', 'Both'] }, notes: { type: 'string', title: 'Notes' } }, required: ['place'] },
      },
    },
    'Thanks.',
  ],
};

const pageTurn: AcpTurn = {
  chunks: [
    ...bash('f1', 'sqlite3 billing.db < weekly-currency.sql', { output: '9 rows' }),
    { update: { sessionUpdate: 'tool_call', toolCallId: 'f2', title: 'mcp__loom__render_html', kind: 'other', status: 'pending', rawInput: {} } },
    { update: { sessionUpdate: 'tool_call_update', toolCallId: 'f2', status: 'completed', rawInput: { title: 'Wrong-currency invoices', html: page } } },
    '37 accounts got at least one invoice in the wrong currency. I can draft the email to them next.',
  ],
  tokens: { inputTokens: 9_000, outputTokens: 2_600, cachedReadTokens: 20_000 },
};

const workingTurn: AcpTurn = {
  chunks: [
    'Reading the retry code before I write anything.\n\n',
    { update: { sessionUpdate: 'tool_call', toolCallId: 'w1', name: 'grep', title: 'grep', kind: 'search', status: 'pending', rawInput: { pattern: 'retry' } } },
    { update: { sessionUpdate: 'tool_call_update', toolCallId: 'w1', status: 'completed', content: text('src/webhooks/retry.ts') } },
  ],
  hold: 'long',
};

function seed({ machine, repos }: { machine: Sandbox['machine']; repos: Repos }): void {
  write(join(repos.web, 'src/cart/types.ts'), 'export interface CartLine {\n  unitPriceCents: number;\n  quantity: number;\n  discount: number;\n}\n');
  write(
    join(repos.web, 'src/cart/total.ts'),
    "import type { CartLine } from './types';\n\nexport function cartTotal(lines: CartLine[]): number {\n  const gross = lines.reduce((sum, line) => sum + line.unitPriceCents * line.quantity * (1 - line.discount), 0);\n  return Math.round(gross);\n}\n",
  );
  write(join(repos.web, 'src/cart/total.test.ts'), "import { expect, it } from 'vitest';\nimport { cartTotal } from './total';\n\nit('sums the lines', () => {\n  expect(cartTotal([{ unitPriceCents: 100, quantity: 2, discount: 0 }])).toBe(200);\n});\n");
  git(repos.web, 'add', '.');
  git(repos.web, 'commit', '-qm', 'Add the cart total');
  git(repos.web, 'push', '-q', 'origin', 'main');
  git(repos.web, 'fetch', '-q', 'origin');

  let random = 7;
  const next = () => (random = (random * 16_807) % 2_147_483_647) / 2_147_483_647;
  const folders = [repos.billing, repos.web, repos.docs];
  let runs = 0;
  for (let day = 6; day >= 1; day--) {
    for (let run = 0; run < 3 + Math.floor(next() * 4); run++) {
      const size = 30_000 + next() * 90_000;
      const at = Date.now() - day * 86_400_000 + Math.floor(next() * 9) * 3_600_000;
      const folder = folders[next() < 0.45 ? 0 : next() < 0.7 ? 1 : 2];
      const model = next() < 0.75 ? MODEL : 'claude-sonnet-5-5';
      const tokens = { inputTokens: Math.round(size * 0.25), outputTokens: Math.round(size * 0.04), cachedReadTokens: Math.round(size * 0.68), cachedWriteTokens: Math.round(size * 0.03) };
      machine.useClaudeCodeOutsideLoom(`seed-${runs++}`, tokens, model, { directory: folder, at, took: 30_000 + Math.floor(next() * 300_000) });
    }
  }
}

const sandbox = await launchSandbox({
  out: process.env.LOOM_DRIVE_OUT,
  headed: !!process.env.LOOM_DRIVE_HEADED,
  viewport: { width: 1920, height: 1080 },
  opencode: opencodeScript({ turns: [workingTurn] }),
  claude: claude([]),
  prepare: seed,
});
const { window, machine, repos } = sandbox;

async function invoke<C extends CommandName>(command: C, params?: Commands[C]['params']): Promise<Commands[C]['result']> {
  return (await window.evaluate(([c, p]) => (globalThis as unknown as { loom: LoomApi }).loom.invoke(c as CommandName, ...((p === undefined ? [] : [p]) as [never])), [command, params] as const)) as Commands[C]['result'];
}

async function current<T extends TopicName>(topic: T): Promise<Topics[T]> {
  return (await window.evaluate(
    (t) =>
      new Promise<unknown>((done) => {
        const stop = (globalThis as unknown as { loom: LoomApi }).loom.subscribe(t as TopicName, (value: unknown) => {
          done(value);
          setTimeout(() => stop());
        });
      }),
    topic,
  )) as Topics[T];
}

async function until<T extends TopicName>(topic: T, ok: (value: Topics[T]) => boolean, what: string): Promise<Topics[T]> {
  const end = Date.now() + 30_000;
  while (Date.now() < end) {
    const value = await current(topic);
    if (ok(value)) return value;
    await window.waitForTimeout(250);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

const ready = (name: string) => (environments: EnvironmentStatus[]) => environments.some((e) => e.agents?.some((a) => a.name === name && a.state === 'ready'));

async function start(turn: AcpTurn, params: Omit<Commands['sessions.create']['params'], 'agent' | 'model' | 'effort'>, title: string, status: Session['status'] = 'waiting'): Promise<Session> {
  machine.installClaude(claude([turn]));
  const session = await invoke('sessions.create', { agent: 'Claude Code', model: 'opus', effort: 'high', ...params });
  await invoke('sessions.rename', { id: session.id, title });
  return (await until('sessions', (sessions) => sessions.some((s) => s.id === session.id && s.status === status), title)).find((s) => s.id === session.id)!;
}

async function open(title: string): Promise<void> {
  await window.getByText(title, { exact: true }).first().click();
  await window.waitForTimeout(1_500);
}

async function expandSection(name: RegExp): Promise<void> {
  const section = window.getByRole('button', { name }).first();
  if ((await section.getAttribute('aria-expanded')) === 'false') await section.click();
}

async function both(name: string): Promise<void> {
  for (const [scheme, theme] of Object.entries(themes)) {
    await invoke('settings.set', { theme });
    await window.mouse.move(1_000, 1_075);
    await window.waitForTimeout(1_200);
    await window.screenshot({ path: join(target, `${name}-${scheme}.png`) });
  }
  await invoke('settings.set', { theme: themes.light });
}

try {
  await until('environments', (environments) => ready('Claude Code')(environments) && ready('OpenCode')(environments), 'the agents');
  await invoke('settings.set', { theme: themes.light });
  const billing = await invoke('projects.link', { path: repos.billing });
  const web = await invoke('projects.link', { path: repos.web });
  const docs = await invoke('projects.link', { path: repos.docs });

  const working = await invoke('sessions.create', { projectId: docs.id, workingCopy: 'worktree', agent: 'OpenCode', model: 'anthropic/claude-sonnet-5-5', prompt: 'Document the webhook retries' });
  await until('sessions', (sessions) => sessions.some((s) => s.id === working.id && s.status === 'working'), 'the working Session');
  await start(approvalTurn, { projectId: billing.id, workingCopy: 'worktree', prompt: 'Rate-limit the webhook retries' }, 'Rate-limit the webhook retries');
  const issue = (await invoke('projects.issues', { id: billing.id })).find((i) => i.number === 12);
  await start(
    mergeRequestTurn,
    { projectId: billing.id, workingCopy: 'worktree', existing: { branch: { name: 'loom/12-invoices-show-the-wrong-currency', remote: false } }, issue, prompt: 'Invoices show the wrong currency' },
    '#12 Invoices show the wrong currency',
  );
  await start(questionTurn, { projectId: web.id, workingCopy: 'worktree', prompt: 'Add a dark mode toggle' }, 'Add a dark mode toggle');
  await start(pageTurn, { projectId: billing.id, workingCopy: 'checkout', prompt: 'Chart how many invoices showed the wrong currency, week by week' }, 'Chart the wrong-currency invoices');
  const cart = await start(changesTurn, { projectId: web.id, workingCopy: 'worktree', prompt: 'The cart total is one cent off when several discounted lines round up. Fix it and add a test.' }, 'Fix the cart total rounding');
  const worktree = cart.workingCopy.path;
  write(
    join(worktree, 'src/cart/total.ts'),
    "import type { CartLine } from './types';\n\nexport function cartTotal(lines: CartLine[]): number {\n  return lines.reduce((sum, line) => sum + lineTotal(line), 0);\n}\n\nfunction lineTotal(line: CartLine): number {\n  const gross = line.unitPriceCents * line.quantity;\n  return Math.round(gross * (1 - line.discount));\n}\n",
  );
  write(
    join(worktree, 'src/cart/total.test.ts'),
    "import { expect, it } from 'vitest';\nimport { cartTotal } from './total';\n\nit('sums the lines', () => {\n  expect(cartTotal([{ unitPriceCents: 100, quantity: 2, discount: 0 }])).toBe(200);\n});\n\nit('rounds each line once, not the sum', () => {\n  const lines = [\n    { unitPriceCents: 333, quantity: 3, discount: 0.15 },\n    { unitPriceCents: 199, quantity: 1, discount: 0.15 },\n  ];\n  expect(cartTotal(lines)).toBe(849 + 169);\n});\n",
  );
  mkdirSync(target, { recursive: true });

  await expandSection(/^Pending approval/);
  await expandSection(/^Working/);

  await open('#12 Invoices show the wrong currency');
  await window.keyboard.press('Control+Shift+M');
  await window.getByText('Invoices use the billing currency').first().waitFor();
  await window.getByText(/^Worked/).first().click();
  await both('session');

  await open('Fix the cart total rounding');
  await window.getByRole('button', { name: /^Show changes/ }).click();
  await window.getByText(/^Worked/).first().click();
  await both('changes');

  await open('Rate-limit the webhook retries');
  await both('approval');

  await open('Chart the wrong-currency invoices');
  await window.frameLocator('iframe').first().getByText('1,284').waitFor();
  await both('page');

  await invoke('usage.read');
  await window.getByRole('button', { name: 'Dashboard' }).click();
  await window.getByText('Tokens per day').waitFor();
  await both('dashboard');

  console.log(`Screenshots written to ${target}`);
} finally {
  await sandbox.stop();
}
