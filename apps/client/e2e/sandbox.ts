import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
// @ts-expect-error TS5097: the project doesn't set allowImportingTsExtensions.
import { Machine, type ClaudeScript, type OpencodeScript } from '../test/seam-a/machine.ts';
// @ts-expect-error TS5097: the project doesn't set allowImportingTsExtensions.
import { standInWrapperScript } from '../test/seam-a/wrapper.ts';

export interface SandboxOptions {
  out?: string;
  headed?: boolean;
  viewport?: { width: number; height: number };
  opencode: OpencodeScript;
  claude?: ClaudeScript;
  prepare?: (sandbox: { machine: Machine; repos: Repos }) => void;
  env?: NodeJS.ProcessEnv;
}

export interface Repos {
  billing: string;
  web: string;
  docs: string;
}

export interface Sandbox {
  app: ElectronApplication;
  window: Page;
  machine: Machine;
  repos: Repos;
  state: { repos: Repos; out: string; userDataDir: string; machineDir: string };
  logs: string[];
  consoleErrors: string[];
  shot(name: string): Promise<string>;
  stop(): Promise<void>;
}

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=Dev', '-c', 'user.email=dev@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: 'pipe' }).toString();
}

export function write(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

export function opencodeScript(acp: OpencodeScript['acp']): OpencodeScript {
  return {
    version: 'opencode v2.1.4',
    integrations: [{ id: 'anthropic', name: 'Anthropic', connections: [{ type: 'api' }] }],
    subagents: [
      { id: 'build', name: 'Build', description: 'The default agent.', mode: 'primary' },
      { id: 'plan', name: 'Plan', description: 'Plans before it builds.', mode: 'primary' },
      { id: 'code-review', description: 'Reviews code.', mode: 'primary' },
      { id: 'explore', description: 'Explores the code.', mode: 'subagent' },
    ],
    models: [
      { providerID: 'opencode', id: 'pulse-free', name: 'Pulse Free', context: 128_000 },
      { providerID: 'anthropic', id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', variants: ['low', 'high', 'max'], context: 200_000 },
      { providerID: 'openai', id: 'gpt-old', name: 'GPT Old', enabled: false },
    ],
    commands: [{ name: 'review', description: 'Review the current changes' }, { name: 'init', description: 'Write AGENTS.md' }],
    skills: [{ id: 'tdd', name: 'tdd', description: 'Test-driven development' }],
  acp,
  };
}

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

export async function launchSandbox(options: SandboxOptions): Promise<Sandbox> {
  const out = options.out ?? mkdtempSync(join(tmpdir(), 'loom-drive-'));
  const shots = join(out, 'shots');
  mkdirSync(shots, { recursive: true });
  const userDataDir = mkdtempSync(join(out, 'profile-'));

  const machine = new Machine();
  machine.installOpencode(options.opencode);
  const branch = 'loom/12-invoices-show-the-wrong-currency';
  machine.installForgeCli('gh', {
    signedInHosts: ['github.com'],
    repoView: { stdout: { nameWithOwner: 'acme/billing-api', url: 'https://github.com/acme/billing-api' } },
    issues: [
      { number: 12, title: 'Invoices show the wrong currency', body: 'When a customer is in EU the currency is USD.', url: 'https://github.com/acme/billing-api/issues/12', labels: ['bug'], author: 'aduval', createdAt: '2026-11-09T10:00:00Z',
        comments: [
          { id: 501, author: 'mlefort', body: 'Only for customers billed in EUR; GBP looks right.', createdAt: '2026-11-09T11:00:00Z' },
          { id: 502, author: 'aduval', body: 'The currency comes from `account.region`, not the invoice.', createdAt: '2026-11-10T09:30:00Z' },
        ],
        timeline: [
          { __typename: 'LabeledEvent', createdAt: '2026-11-09T10:01:00Z', actor: { login: 'aduval' }, label: { name: 'bug' } },
          { __typename: 'AssignedEvent', createdAt: '2026-11-09T12:00:00Z', actor: { login: 'aduval' }, assignee: { login: 'octocat' } },
          { __typename: 'CrossReferencedEvent', createdAt: '2026-11-10T10:00:00Z', actor: { login: 'octocat' }, willCloseTarget: true, source: { __typename: 'PullRequest', number: 40, title: 'Invoices use the billing currency', url: 'https://github.com/acme/billing-api/pull/40', repository: { nameWithOwner: 'acme/billing-api' } } },
        ],
      },
      { number: 15, title: 'Add CSV export', body: 'Export invoices to CSV.', url: 'https://github.com/acme/billing-api/issues/15' },
    ],
    mineIssues: [
      { number: 12, title: 'Invoices show the wrong currency', url: 'https://github.com/acme/billing-api/issues/12', repository: 'acme/billing-api', labels: ['bug'], milestone: 'v2.4', author: 'aduval', createdAt: '2026-11-09T10:00:00Z', updatedAt: '2026-11-10T09:30:00Z' },
      { number: 15, title: 'Add CSV export', url: 'https://github.com/acme/billing-api/issues/15', repository: 'acme/billing-api', labels: ['feature'], createdAt: '2026-11-05T10:00:00Z' },
      { number: 88, title: 'Document the webhook retries', url: 'https://github.com/acme/handbook/issues/88', repository: 'acme/handbook', labels: ['docs'], author: 'mlefort', createdAt: '2026-11-02T10:00:00Z', updatedAt: '2026-11-08T10:00:00Z' },
    ],
    mine: [
      { number: 52, title: 'Rewrite the reconciliation job so that a provider outage no longer blocks the nightly export for every other tenant', url: 'https://github.com/acme/billing-api/pull/52', repository: 'acme/billing-api', roles: ['review-requested'], author: 'mlefort', checks: 'SUCCESS', branch: 'reconciliation', updatedAt: daysAgo(1) },
      { number: 40, title: 'Invoices use the billing currency', url: 'https://github.com/acme/billing-api/pull/40', repository: 'acme/billing-api', roles: ['authored'], checks: 'FAILURE', branch, updatedAt: daysAgo(2) },
      { number: 7, title: 'Onboarding guide', url: 'https://github.com/acme/handbook/pull/7', repository: 'acme/handbook', roles: ['assigned'], author: 'aduval', draft: true, approved: true, updatedAt: daysAgo(3) },
      { number: 53, title: 'Fix a typo in the README', url: 'https://github.com/acme/billing-api/pull/53', repository: 'acme/billing-api', roles: ['review-requested'], author: 'newcomer', checks: 'PENDING', fromFork: true, updatedAt: daysAgo(12) },
    ],
    mergeRequests: [
      {
        number: 40,
        url: 'https://github.com/acme/billing-api/pull/40',
        branch,
        oid: 'abc123',
        title: 'Invoices use the billing currency',
        author: 'octocat',
        description: [
          '<!-- Say what this changes and why. -->',
          '## What',
          '',
          'Invoices showed every amount in euros, whatever the account is billed in. Closes #12.',
          '',
          '## How',
          '',
          "- `currencyFor(account)` picks the account's billing currency, with EUR as the fallback.",
          '- `formatAmount` takes the currency.',
          '',
          '```mermaid',
          'flowchart LR',
          '  showInvoice --> currencyFor --> formatAmount',
          '```',
        ].join('\n'),
        reviewers: ['carol'],
        commits: 2,
        additions: 67,
        deletions: 1,
        changedFiles: 3,
        files: [
          { filename: 'src/currency.ts', status: 'added', additions: 9, deletions: 0, patch: "@@ -0,0 +1,9 @@\n+export const FALLBACK_CURRENCY = 'EUR';\n+\n+export function currencyFor(account: { billingCurrency?: string }): string {\n+  return account.billingCurrency ?? FALLBACK_CURRENCY;\n+}\n+\n+export function formatAmount(cents: number, currency: string): string {\n+  return `${(cents / 100).toFixed(2)} ${currency}`;\n+}" },
          { filename: 'src/invoices/show.ts', status: 'modified', additions: 3, deletions: 1, patch: "@@ -1,3 +1,5 @@\n+import { currencyFor, formatAmount } from '../currency';\n+\n export function showInvoice(invoice: Invoice, account: Account): string {\n-  return `€${(invoice.total / 100).toFixed(2)}`;\n+  return formatAmount(invoice.total, currencyFor(account));\n }\n" },
          { filename: 'docs/logo.png', status: 'added', additions: 0, deletions: 0 },
        ],
        comments: [{ id: 1, author: 'alice', body: 'Can we keep the old helper around for one release?', url: 'https://github.com/acme/billing-api/pull/40#c1', createdAt: '2026-11-01T10:30:00Z' }],
        reviews: [{ id: 2, author: 'bob', state: 'CHANGES_REQUESTED', body: 'A few things', url: 'https://github.com/acme/billing-api/pull/40#r2', submittedAt: '2026-11-01T10:00:00Z', comments: [{ path: 'src/currency.ts', line: 3, body: 'This should use `Intl.NumberFormat`', url: 'https://github.com/acme/billing-api/pull/40#c3', createdAt: '2026-11-01T10:00:00Z' }] },
          { id: 3, author: 'octocat', state: 'COMMENTED', url: 'https://github.com/acme/billing-api/pull/40#r3', submittedAt: '2026-11-01T10:20:00Z', comments: [{ path: 'src/currency.ts', line: 3, body: 'Good idea, on it.', url: 'https://github.com/acme/billing-api/pull/40#c4', createdAt: '2026-11-01T10:20:00Z', replyTo: 'https://github.com/acme/billing-api/pull/40#c3' }] }],
        timeline: [
          { __typename: 'ReviewRequestedEvent', createdAt: '2026-11-01T09:00:00Z', actor: { login: 'octocat' }, requestedReviewer: { login: 'bob' } },
          { __typename: 'ReviewRequestedEvent', createdAt: '2026-11-01T09:00:00Z', actor: { login: 'octocat' }, requestedReviewer: { login: 'carol' } },
          { __typename: 'PullRequestCommit', commit: { oid: 'abc123', committedDate: '2026-11-01T10:25:00Z', author: { name: 'Octo Cat', user: { login: 'octocat' } } } },
        ],
        threads: [
          {
            id: 'PRRT_kwDOA1',
            path: 'src/currency.ts',
            line: 3,
            code: 'export function currencyFor(account: { billingCurrency?: string }): string {',
            changesRequested: true,
            comments: [{ author: 'bob', body: 'This should use `Intl.NumberFormat`', url: 'https://github.com/acme/billing-api/pull/40#c3', createdAt: '2026-11-01T10:00:00Z' }],
          },
        ],
        checks: [
          { id: 5, name: 'test', status: 'COMPLETED', conclusion: 'FAILURE', url: 'https://github.com/acme/billing-api/actions/5' },
          { id: 6, name: 'lint', status: 'COMPLETED', conclusion: 'SUCCESS' },
        ],
        conflicts: false,
      },
    ],
  });
  machine.installEditor('code');
  const claudeEnv: NodeJS.ProcessEnv = {};
  if (options.claude) {
    machine.installClaude(options.claude);
    const wrapper = join(machine.dir, 'claude-agent-acp');
    writeFileSync(wrapper, standInWrapperScript('local', 'linux-x64'), { mode: 0o755 });
    claudeEnv.LOOM_CLAUDE_AGENT_ACP = wrapper;
  }

  const repos: Repos = {
    billing: machine.gitRepo('billing-api', { origin: 'git@github.com:acme/billing-api.git' }),
    web: machine.gitRepo('web-frontend'),
    docs: machine.gitRepo('docs-site-with-a-rather-long-name'),
  };
  {
    const repo = repos.billing;
    for (const file of ['src/currency.ts', 'src/invoice.ts', 'src/api/routes.ts', 'src/ui/Invoice.tsx', 'README.md', 'package.json']) write(join(repo, file), `// ${file}\nexport const v = 1;\nexport function f(a: number) {\n  return a + 1;\n}\n`);
    write(join(repo, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'Initial commit');
    git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    git(repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
    git(repo, 'checkout', '-q', '-b', branch);
    write(join(repo, 'src/currency.ts'), '// src/currency.ts\nexport const v = 2;\nexport function format(amount: number, currency: string) {\n  return `${amount.toFixed(2)} ${currency}`;\n}\nexport function f(a: number) {\n  return a + 1;\n}\n');
    write(join(repo, 'src/ui/InvoiceRow.tsx'), 'export function InvoiceRow() {\n  return null;\n}\n');
    write(join(repo, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n' + Array.from({ length: 60 }, (_, i) => `pkg${i}: 1.0.${i}\n`).join(''));
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'Fix currency');
    write(join(repo, 'README.md'), '# Billing API\n\nCurrency now follows the customer.\n');
    git(repo, 'checkout', '-q', 'main');
  }
  {
    const repo = repos.web;
    write(join(repo, 'src/App.tsx'), 'export function App() {\n  return <h1>Hello</h1>;\n}\n');
    write(join(repo, 'README.md'), '# Web\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'Initial commit');
    const bare = join(repo, '..', 'web-frontend-origin.git');
    execFileSync('git', ['init', '-q', '--bare', bare]);
    git(repo, 'remote', 'add', 'origin', bare);
    git(repo, 'push', '-q', 'origin', 'main');
    git(repo, 'fetch', '-q', 'origin');
    git(repo, 'remote', 'set-head', 'origin', 'main');
  }
  {
    const repo = repos.docs;
    write(join(repo, 'index.md'), '# Docs\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'Initial commit');
  }

  options.prepare?.({ machine, repos });

  const app: ElectronApplication = await electron.launch({
    args: [...(options.headed ? [] : ['--ozone-platform=headless']), appDir],
    env: { ...machine.bridgeEnv(), LOOM_USER_DATA_DIR: userDataDir, ...claudeEnv, ...options.env },
  });
  const logs: string[] = [];
  app.process().stdout?.on('data', (chunk) => logs.push(String(chunk)));
  app.process().stderr?.on('data', (chunk) => logs.push(String(chunk)));
  const window: Page = await app.firstWindow({ timeout: 20_000 });
  await window.setViewportSize(options.viewport ?? { width: 1400, height: 900 });
  const consoleErrors: string[] = [];
  window.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning') consoleErrors.push(`${message.type()}: ${message.text()}`);
  });
  window.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`));

  let shotCount = 0;
  return {
    app,
    window,
    machine,
    repos,
    state: { repos, out, userDataDir, machineDir: machine.dir },
    logs,
    consoleErrors,
    async shot(name) {
      const path = join(shots, `${String(++shotCount).padStart(3, '0')}-${name}.png`);
      await window.screenshot({ path });
      return path;
    },
    async stop() {
      await app.close().catch(() => undefined);
      rmSync(machine.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    },
  };
}
