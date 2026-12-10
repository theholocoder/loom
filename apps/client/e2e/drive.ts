// Drives the built app in a sandbox for an agent to look at, see the
// drive-loom skill: a temporary profile, three seeded git repositories, and
// the seam A stand-ins for `opencode`, `gh` and an editor. It serves
//   POST /run   the body of an async function, run with { window, app, machine, shot, state, logs, consoleErrors } in scope; what it returns comes back as JSON
//   POST /stop  closes the app, removes the sandbox and exits
// Env: LOOM_DRIVE_PORT (default 7788), LOOM_DRIVE_OUT (screenshots and profile; default a temp folder), LOOM_DRIVE_HEADED=1 to show the window.
import { createServer } from 'node:http';
import type { AcpTurn } from '../test/seam-a/machine.ts';
// Node runs this file as is, so the import names the file it loads.
// @ts-expect-error TS5097: the project doesn't set allowImportingTsExtensions.
import { launchSandbox, opencodeScript } from './sandbox.ts';

const port = Number(process.env.LOOM_DRIVE_PORT ?? 7788);

const thought = (text: string) => ({ update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text } } });
const tool = (sessionUpdate: string, fields: Record<string, unknown>) => ({ update: { sessionUpdate, ...fields } });
const text = (value: string) => [{ type: 'content', content: { type: 'text', text: value } }];

/** What each agent process plays, one turn per prompt (see the skill). */
const turns: AcpTurn[] = [
  {
    chunks: [
      thought('The tests fail '),
      thought('on a typo in the reducer.'),
      'Let me look at the code.\n\n',
      tool('tool_call', { toolCallId: 'call_1', name: 'read', title: 'read', kind: 'read', status: 'pending', locations: [{ path: 'src/app.ts' }], rawInput: { filePath: 'src/app.ts' } }),
      tool('tool_call_update', { toolCallId: 'call_1', status: 'completed', content: text('export const app = 1;') }),
      tool('tool_call', { toolCallId: 'call_2', name: 'bash', title: 'pnpm test', kind: 'execute', status: 'in_progress', rawInput: { command: 'pnpm test' } }),
      tool('tool_call_update', { toolCallId: 'call_2', status: 'failed', rawOutput: { output: 'FAIL src/app.test.ts\n  ✕ adds (3 ms)\n\nExpected: 2\nReceived: 3', metadata: { exit: 1 } } }),
      tool('tool_call', { toolCallId: 'call_3', name: 'edit', title: 'edit', kind: 'edit', status: 'completed', locations: [{ path: 'src/app.ts' }], content: [...text('Edit applied successfully.'), { type: 'diff', path: 'src/app.ts', oldText: 'export const app = 1;\n', newText: 'export const app = 2;\n' }] }),
      { update: { sessionUpdate: 'plan', entries: [{ content: 'Read the failing test', status: 'completed', priority: 'high' }, { content: 'Fix the reducer', status: 'in_progress', priority: 'high' }, { content: 'Run the suite', status: 'pending', priority: 'medium' }] } },
      '## Fixed\n\nThe reducer added `1` twice. I changed:\n\n```ts\nexport const app = 2;\n```\n\n| File | Change |\n|---|---|\n| `src/app.ts` | constant fixed |\n\n- [x] tests pass\n- [ ] docs\n\nSee [the docs](https://example.com).',
    ],
    used: 54_000,
    cost: 0.42,
    tokens: { inputTokens: 12000, outputTokens: 800, cachedReadTokens: 30000 },
  },
  {
    chunks: [
      'I need to run a command outside the working copy.',
      { permission: { toolCallId: 'p1', name: 'shell', title: 'rm -rf ../build-cache', kind: 'execute', locations: [{ path: '/tmp' }], rawInput: { command: 'rm -rf ../build-cache', cwd: '/tmp' } } },
      { elicit: { message: 'Which database should the migration target?', requestedSchema: { type: 'object', properties: { db: { type: 'string', title: 'Database', enum: ['postgres', 'sqlite'] }, notes: { type: 'string', title: 'Notes' } }, required: ['db'] } } },
      'Thanks, done.',
    ],
    used: 90_000,
    cost: 0.9,
  },
  { chunks: ['Working on the long task…'], hold: 'long' },
  { chunks: ['Trying'], error: 'Provider error: rate limit exceeded (429). Try again later.' },
  subagentsTurn(),
];

/**
 * A turn that starts a Subagent, as OpenCode 2.4.2 reports it: it reads,
 * starts a nested Subagent that completes, and runs until `subagent` is
 * released; its result then starts the parent's next run.
 */
function subagentsTurn(): AcpTurn {
  const child = (id: string, what: Record<string, unknown>, parent = '$ROOT', depth = 1, title = 'Explore auth') => ({
    notify: { method: 'opencode/session/child_update', params: { rootSessionId: '$ROOT', childSessionId: id, parentSessionId: parent, depth, title, ...what } },
  });
  const inChild = (update: Record<string, unknown>) => child('ses_explore', { type: 'update', update: { ...update, toolCallId: `ses_explore:${String(update.toolCallId)}` } });
  const starts = (callId: string, id: string, input: Record<string, string>, send: (update: Record<string, unknown>) => AcpTurn['after'] extends Array<infer C> | undefined ? C : never, parent?: string, depth?: number) => [
    send({ sessionUpdate: 'tool_call', toolCallId: callId, name: 'subagent', title: 'subagent', kind: 'think', status: 'pending', rawInput: {} }),
    send({ sessionUpdate: 'tool_call_update', toolCallId: callId, status: 'in_progress', kind: 'think', rawInput: input }),
    child(id, { type: 'status', status: 'created' }, parent, depth, input.description),
    send({ sessionUpdate: 'tool_call_update', toolCallId: callId, status: 'completed', content: text(`The subagent is working in the background (sessionID: ${id}).`), rawOutput: { metadata: { sessionID: id, status: 'running' } } }),
    child(id, { type: 'status', status: 'running' }, parent, depth, input.description),
  ];
  return {
    chunks: [
      "I'll have a Subagent explore the auth code while I wait.",
      ...starts('call_explore', 'ses_explore', { agent: 'explore', description: 'Explore auth', prompt: 'Find where sessions are checked.' }, (update) => ({ update })),
    ],
    after: [
      child('ses_explore', { type: 'update', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Looking for where sessions are checked.' } } }),
      inChild({ sessionUpdate: 'tool_call', toolCallId: 'call_grep', name: 'grep', title: 'grep', kind: 'search', status: 'pending', rawInput: { pattern: 'checkSession' } }),
      inChild({ sessionUpdate: 'tool_call_update', toolCallId: 'call_grep', status: 'completed', content: text('src/auth.ts:12: export function checkSession(req) {') }),
      ...starts('call_tests', 'ses_tests', { agent: 'general', description: 'Read the auth tests', prompt: 'Read auth.test.ts.', model: 'anthropic/claude-sonnet-5-5' }, inChild, 'ses_explore', 2),
      child('ses_tests', { type: 'update', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'The tests cover expired sessions only.' } } }, 'ses_explore', 2, 'Read the auth tests'),
      child('ses_tests', { type: 'status', status: 'completed' }, 'ses_explore', 2, 'Read the auth tests'),
      { hold: 'subagent' },
      child('ses_explore', { type: 'update', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Sessions are checked in `src/auth.ts`, line 12.' } } }),
      child('ses_explore', { type: 'status', status: 'completed' }),
      'The Subagent found it: sessions are checked in `src/auth.ts`.',
    ],
  };
}

/** What Session highlights' checks answer, one per check: notes on the first turn, then a resolution. */
const highlightTurns: AcpTurn[] = [
  {
    chunks: [
      JSON.stringify({
        add: [
          { kind: 'for-you', text: 'Run the currency migration before deploying: `src/currency.ts:2` now falls back to EUR.' },
          { kind: 'risk', text: 'Invoices cached before the change keep their old currency.' },
          { kind: 'assumption', text: 'Assumed every EU customer bills in EUR.' },
          { kind: 'not-done', text: 'The failing test was skipped rather than fixed.' },
        ],
        resolve: [],
      }),
    ],
    tokens: { inputTokens: 900, outputTokens: 120 },
  },
  { chunks: [JSON.stringify({ add: [{ kind: 'decision', text: 'Kept the old API for one more release.' }], resolve: [{ id: 4, reason: 'The test was fixed in this turn.' }] })] },
];

const sandbox = await launchSandbox({
  out: process.env.LOOM_DRIVE_OUT,
  headed: !!process.env.LOOM_DRIVE_HEADED,
  opencode: opencodeScript({ images: true, turns, highlightTurns }),
  // LOOM_SENTRY=1 makes the app report to Sentry, to see what it sends (src/main/telemetry.ts).
  env: process.env.LOOM_SENTRY ? { LOOM_SENTRY: process.env.LOOM_SENTRY } : {},
});
const { window, app, machine, shot, state, logs, consoleErrors } = sandbox;

type Script = (...args: unknown[]) => Promise<unknown>;
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor as new (...args: string[]) => Script;
const server = createServer(async (req, res) => {
  if (req.method === 'POST' && req.url === '/stop') {
    await sandbox.stop();
    res.end('stopped\n');
    server.close();
    process.exit(0);
  }
  if (req.method !== 'POST' || req.url !== '/run') {
    res.statusCode = 404;
    res.end('POST /run or /stop\n');
    return;
  }
  let body = '';
  for await (const chunk of req) body += String(chunk);
  try {
    const script = new AsyncFunction('window', 'app', 'machine', 'shot', 'state', 'logs', 'consoleErrors', body);
    const result = await script(window, app, machine, shot, state, logs, consoleErrors);
    res.end(JSON.stringify(result ?? null, null, 1) + '\n');
  } catch (error) {
    res.statusCode = 500;
    res.end(String((error as Error).stack ?? error) + '\n');
  }
});
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => void sandbox.stop().then(() => process.exit(0)));
server.listen(port, '127.0.0.1', () => console.log(`drive ready on ${port} ${JSON.stringify(state)}`));
