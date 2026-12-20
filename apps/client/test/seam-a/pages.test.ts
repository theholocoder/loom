import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { embedImages, type LocalImage } from '../../src/main/sessions/pages';
import { tempDirOf } from '../../src/main/environments/folders';
import { isPrivateHost } from '../../src/main/private-hosts';
import { turnsOf } from '../../src/main/sessions/turn-digest';
import type { EnvironmentStatus, TranscriptItem } from '../../src/shared/api';
import { startMain, tempDir, tempMachine, waitFor, type AcpTurn, type MainHarness } from './harness';
import type { Machine } from './machine';

type Page = Extract<TranscriptItem, { kind: 'html' }>;
type Chunk = NonNullable<AcpTurn['chunks']>[number];

const PNG = Buffer.from('89504e470d0a1a0a0000', 'hex');
const ready = (envs: EnvironmentStatus[]) => envs.find((e) => e.id === 'native')?.agents?.some((a) => a.state === 'ready') === true;
const pages = (items: TranscriptItem[]) => items.filter((i): i is Page => i.kind === 'html');
const said = (text: string) => (items: TranscriptItem[]) => items.some((i) => i.kind === 'agent' && i.text.includes(text));

function renders(title: string, html: string, { name = 'loom_render_html', status = 'completed' } = {}): Chunk[] {
  return [
    { update: { sessionUpdate: 'tool_call', toolCallId: 'call_page', title: name, kind: 'other', status: 'pending', rawInput: {} } },
    { update: { sessionUpdate: 'tool_call_update', toolCallId: 'call_page', status: 'in_progress', rawInput: { title, html } } },
    { update: { sessionUpdate: 'tool_call_update', toolCallId: 'call_page', status } },
    { update: { sessionUpdate: 'tool_call_update', toolCallId: 'call_page', status, rawInput: { title, html } } },
    'There it is.',
  ];
}

const rendersFile = (args: Record<string, unknown>, unreported = false): Chunk => ({ loomTool: { name: 'render_html', arguments: args, unreported } });
const toolCards = (items: TranscriptItem[]) => items.filter((i) => i.kind === 'tool');

async function ran(scripted: AcpTurn[] | ((machine: Machine) => AcpTurn[]), prepare: (checkout: string) => void = () => {}) {
  const machine = tempMachine();
  const turns = typeof scripted === 'function' ? scripted(machine) : scripted;
  machine.installOpencode({ version: 'opencode v2.1.4', integrations: [{ id: 'anthropic', name: 'Anthropic', connections: [{ type: 'api' }] }], acp: { turns } });
  const checkout = machine.gitRepo('billing-api');
  prepare(checkout);
  const userDataDir = tempDir('loom-pages-');
  const main = await startMain({ machine, userDataDir });
  await waitFor(main.api, 'environments', ready);
  const project = await main.api.invoke('projects.link', { path: checkout });
  const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Chart it' });
  return { machine, main, id, userDataDir };
}

async function shown(main: MainHarness, id: number): Promise<Page> {
  const items = await waitFor(main.api, 'transcript', (list) => pages(list).some((p) => p.page), { sessionId: id });
  return pages(items)[0]!;
}

describe('a page the agent renders', () => {
  it.each(['loom_render_html', 'mcp__loom__render_html'])('shows in the conversation where the agent called %s, apart from its tool card', async (name) => {
    const { main, id } = await ran([{ chunks: renders(' Sales ', '<h1>Q3</h1>', { name }) }]);
    await waitFor(main.api, 'transcript', said('There it is.'), { sessionId: id });
    const page = await shown(main, id);

    expect(page).toMatchObject({ title: 'Sales' });
    const items = await waitFor(main.api, 'transcript', () => true, { sessionId: id });
    expect(items.map((i) => i.kind)).toEqual(['user', 'tool', 'html', 'agent']);
    expect(items[1]).toMatchObject({ kind: 'tool', status: 'completed', input: '{\n  "title": "Sales"\n}'.replace('Sales', ' Sales ') });
    expect(await main.api.invoke('sessions.pageSource', { id, itemId: page.id })).toBe('<h1>Q3</h1>');
    expect(await main.api.invoke('sessions.page', { id, itemId: page.id, key: page.key })).toMatch(/<h1>Q3<\/h1>$/);
    await expect(main.api.invoke('sessions.page', { id, itemId: page.id, key: 'guessed' })).rejects.toThrow();
  });

  it('shows once when a Code Mode script called the tool, however often its end is reported', async () => {
    const ended = {
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_script',
        status: 'completed',
        rawOutput: { metadata: { toolCalls: [{ tool: 'loom.render_html', status: 'completed', input: { title: 'Sales', html: '<p>Q3' } }, { tool: 'loom.render_html', status: 'error', input: { title: 'No', html: '<p>No' } }] } },
      },
    };
    const { main, id } = await ran([{ chunks: [{ update: { sessionUpdate: 'tool_call', toolCallId: 'call_script', name: 'execute', title: 'execute', kind: 'other', status: 'pending', rawInput: {} } }, ended, ended, 'Done.'] }]);
    const items = await waitFor(main.api, 'transcript', said('Done.'), { sessionId: id });

    expect(pages(items).map((p) => p.title)).toEqual(['Sales']);
  });

  it('is kept whole over the cap on tool input, across a restart', async () => {
    const html = `<p>${'é'.repeat(250_000)}</p>`;
    const { machine, main, id, userDataDir } = await ran([{ chunks: renders('Big', html) }]);
    const page = await shown(main, id);
    await waitFor(main.api, 'sessions', (list) => list.some((s) => s.id === id && s.status === 'waiting'));
    await main.close();

    const again = await startMain({ machine, userDataDir });
    expect(pages(await waitFor(again.api, 'transcript', (list) => list.length > 0, { sessionId: id }))).toEqual([page]);
    expect(await again.api.invoke('sessions.pageSource', { id, itemId: page.id })).toBe(html);
  });

  it('goes with its Session', async () => {
    const { main, id, userDataDir } = await ran([{ chunks: renders('Sales', '<p>Q3') }]);
    await shown(main, id);
    await waitFor(main.api, 'sessions', (list) => list.some((s) => s.id === id && s.status === 'waiting'));
    expect(readdirSync(join(userDataDir, 'attachments'))).toEqual([String(id)]);

    await main.api.invoke('sessions.delete', { id });
    expect(readdirSync(join(userDataDir, 'attachments'))).toEqual([]);
  });

  it.each([
    ['the call failed', renders('Sales', '<p>Q3', { status: 'failed' })],
    ['it has no title', renders(' ', '<p>Q3')],
    ['it is empty', renders('Sales', '\n')],
    ['OpenCode cut it', renders('Sales', '<p>Q3… [36914 more chars]')],
    ['it is too big', renders('Sales', 'x'.repeat(1024 * 1024 + 1))],
    ["another server's tool made it", renders('Sales', '<p>Q3', { name: 'other_render_html' })],
  ])('is not shown when %s', async (_why, chunks) => {
    const { main, id } = await ran([{ chunks }]);
    const items = await waitFor(main.api, 'transcript', said('There it is.'), { sessionId: id });
    expect(pages(items)).toEqual([]);
  });

  it("stays a tool card in a Subagent's conversation", async () => {
    const child = (what: Record<string, unknown>): Chunk => ({ notify: { method: 'opencode/session/child_update', params: { rootSessionId: '$ROOT', childSessionId: 'ses_child', parentSessionId: '$ROOT', depth: 1, title: 'Chart', ...what } } }) as Chunk;
    const call = { toolCallId: 'ses_child:call_page', title: 'loom_render_html', kind: 'other' };
    const { main, id } = await ran([
      {
        chunks: [
          child({ type: 'status', status: 'running' }),
          child({ type: 'update', update: { sessionUpdate: 'tool_call', ...call, status: 'pending', rawInput: { title: 'Sales', html: '<p>Q3' } } }),
          child({ type: 'update', update: { sessionUpdate: 'tool_call_update', toolCallId: call.toolCallId, status: 'completed' } }),
          child({ type: 'status', status: 'completed' }),
          'Done.',
        ],
      },
    ]);
    const items = await waitFor(main.api, 'transcript', said('Done.'), { sessionId: id });
    expect(pages(items)).toEqual([]);
    const own = await waitFor(main.api, 'subagentTranscript', (list) => list.some((i) => i.kind === 'tool' && i.status === 'completed'), { sessionId: id, subagentId: 'ses_child' });
    expect(own.map((i) => i.kind)).toEqual(['tool']);
  });

  it('embeds the local images it names, as they were, and says which it could not', async () => {
    const html = '<img alt="a" src="docs/shot.png"><img src=docs/shot.png><img src="docs/notes.png"><img src="https://example.com/x.png">';
    const { main, id } = await ran([{ chunks: renders('Shots', html) }], (checkout) => {
      mkdirSync(join(checkout, 'docs'));
      writeFileSync(join(checkout, 'docs/shot.png'), PNG);
      writeFileSync(join(checkout, 'docs/notes.png'), 'not an image');
    });
    const page = await shown(main, id);
    const document = await main.api.invoke('sessions.page', { id, itemId: page.id, key: page.key });

    const data = `data:image/png;base64,${PNG.toString('base64')}`;
    expect(document).toContain(`<img alt="a" src="${data}"><img src="${data}"><img src="data:image/svg+xml,`);
    expect(decodeURIComponent(document.slice(document.indexOf('data:image/svg')))).toContain('Image not available');
    expect(document).toContain('<img src="https://example.com/x.png">');
    expect(await main.api.invoke('sessions.pageSource', { id, itemId: page.id })).toBe(html);
  });

  it.skipIf(process.platform === 'win32')('embeds images from a WSL distro', async () => {
    const machine = tempMachine();
    machine.installWsl(['Ubuntu']);
    machine.installOpencode({ version: 'opencode v2.1.4', integrations: [{ id: 'anthropic', name: 'Anthropic', connections: [{ type: 'api' }] }], acp: { turns: [{ chunks: renders('Shot', '<img src="shot.png">') }] } });
    const checkout = machine.gitClone(machine.gitOrigin('billing-api', 'main'), 'billing-api');
    writeFileSync(join(checkout, 'shot.png'), PNG);
    const main = await startMain({ machine });
    await waitFor(main.api, 'environments', (envs) => envs.some((e) => e.id === 'wsl:Ubuntu'));
    const project = await main.api.invoke('projects.link', { path: checkout, environmentId: 'wsl:Ubuntu' });
    const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Show it' });

    const page = await shown(main, id);
    expect(await main.api.invoke('sessions.page', { id, itemId: page.id, key: page.key })).toContain(`<img src="data:image/png;base64,${PNG.toString('base64')}">`);
  });

  it("gives a Session reading a Nested session's turns its title only", () => {
    const [turn] = turnsOf([{ kind: 'user', id: 0, text: 'Chart it' }, { kind: 'html', id: 1, title: 'Sales', key: 'c0ffee', source: 'a', page: 'b' }], -1);
    expect(turn!.lines).toEqual(['User: Chart it', 'Agent showed the user a page: Sales']);
  });
});

describe('a page the agent gives as a file', () => {
  it('shows once, as the file was when the agent called, also after the file is gone and Loom restarts', async () => {
    const html = '<h1>Q3 é</h1><img src="docs/shot.png">';
    let file = '';
    const { machine, main, id, userDataDir } = await ran([{ chunks: [rendersFile({ title: 'Sales', path: 'docs/sales.html' }), { hold: 'rewritten' }, rendersFile({ title: 'Sales', path: 'docs/sales.html' }), 'There it is.'] }], (checkout) => {
      mkdirSync(join(checkout, 'docs'));
      file = join(checkout, 'docs/sales.html');
      writeFileSync(file, html);
      writeFileSync(join(checkout, 'docs/shot.png'), PNG);
    });
    await shown(main, id);
    writeFileSync(file, '<h1>Q4</h1>');
    machine.release('rewritten');
    const items = await waitFor(main.api, 'transcript', (list) => said('There it is.')(list) && pages(list).length === 2 && pages(list).every((p) => p.page), { sessionId: id });
    expect(items.map((i) => i.kind)).toEqual(['user', 'tool', 'html', 'tool', 'html', 'agent']);
    expect(toolCards(items)[0]!.output).toContain("Don't describe it");
    expect(items[1]).toMatchObject({ status: 'completed', input: JSON.stringify({ title: 'Sales', path: 'docs/sales.html' }, null, 2) });
    await waitFor(main.api, 'sessions', (list) => list.some((s) => s.id === id && s.status === 'waiting'));
    rmSync(file);
    await main.close();

    const again = await startMain({ machine, userDataDir });
    const [first, second] = pages(await waitFor(again.api, 'transcript', (list) => list.length > 0, { sessionId: id }));
    expect(first!.title).toBe('Sales');
    expect(await again.api.invoke('sessions.pageSource', { id, itemId: first!.id })).toBe(html);
    expect(await again.api.invoke('sessions.page', { id, itemId: first!.id, key: first!.key })).toContain(`<img src="data:image/png;base64,${PNG.toString('base64')}">`);
    expect(await again.api.invoke('sessions.pageSource', { id, itemId: second!.id })).toBe('<h1>Q4</h1>');
  });

  it('shows from the temp directory', async () => {
    let file = '';
    const { main, id } = await ran((machine) => {
      const temp = tempDirOf({ os: process.platform === 'win32' ? 'windows' : process.platform, home: machine.home });
      mkdirSync(temp, { recursive: true });
      file = join(temp, `loom-page-${randomUUID()}.html`);
      writeFileSync(file, '<h1>Q3</h1>');
      return [{ chunks: [rendersFile({ title: 'Sales', path: file })] }];
    });
    try {
      const page = await shown(main, id);
      expect(await main.api.invoke('sessions.pageSource', { id, itemId: page.id })).toBe('<h1>Q3</h1>');
    } finally {
      rmSync(file);
    }
  });

  it.each([
    ['a Code Mode script', { update: { sessionUpdate: 'tool_call_update', toolCallId: 'call_script', status: 'completed', rawOutput: { metadata: { toolCalls: [{ tool: 'loom.render_html', status: 'completed', input: { title: 'Sales', path: 'sales.html' } }] } } } }],
    ["Claude Code's name for the tool", { update: { sessionUpdate: 'tool_call', toolCallId: 'call_page', title: 'mcp__loom__render_html', kind: 'other', status: 'completed', rawInput: { title: 'Sales', path: 'sales.html' } } }],
  ])('shows when called through %s', async (_how, reported: Chunk) => {
    const script: Chunk = { update: { sessionUpdate: 'tool_call', toolCallId: 'call_script', name: 'execute', title: 'execute', kind: 'other', status: 'pending', rawInput: {} } };
    const { main, id } = await ran([{ chunks: [script, rendersFile({ title: 'Sales', path: 'sales.html' }, true), reported, 'There it is.'] }], (checkout) => writeFileSync(join(checkout, 'sales.html'), '<h1>Q3</h1>'));
    const page = await shown(main, id);
    expect(await main.api.invoke('sessions.pageSource', { id, itemId: page.id })).toBe('<h1>Q3</h1>');
  });

  it("shows the file as it is now, not as a Subagent's call of the same page read it", async () => {
    const page = { title: 'Sales', path: 'sales.html' };
    let file = '';
    const { machine, main, id } = await ran([{ chunks: [rendersFile(page, true), 'The Subagent is done.', { hold: 'edited' }, rendersFile(page), 'There it is.'] }], (checkout) => {
      file = join(checkout, 'sales.html');
      writeFileSync(file, '<h1>Q3</h1>');
    });
    expect(pages(await waitFor(main.api, 'transcript', said('The Subagent is done.'), { sessionId: id }))).toEqual([]);
    writeFileSync(file, '<h1>Q4</h1>');
    machine.release('edited');
    const items = await waitFor(main.api, 'transcript', (list) => said('There it is.')(list) && pages(list).some((p) => p.page), { sessionId: id });
    expect(pages(items)).toHaveLength(1);
    expect(await main.api.invoke('sessions.pageSource', { id, itemId: pages(items)[0]!.id })).toBe('<h1>Q4</h1>');
  });

  it('is refused, saying why, and not shown', async () => {
    const outside = join(process.platform === 'win32' ? tempDir('loom-elsewhere-') : '/etc', 'hosts');
    if (process.platform === 'win32') writeFileSync(outside, '<p>secret');
    const linked = process.platform === 'win32' ? outside : 'link.html';
    const calls = [
      { title: 'Sales', path: outside },
      { title: 'Sales', path: linked },
      { title: 'Sales', path: 'gone.html' },
      { title: 'Sales', path: 'big.html' },
      { title: 'Sales', path: 'sales.html', html: '<p>Q3' },
      { title: 'Sales' },
    ];
    const { main, id } = await ran([{ chunks: [...calls.map((call) => rendersFile(call)), 'There it is.'] }], (checkout) => {
      writeFileSync(join(checkout, 'sales.html'), '<p>Q3');
      writeFileSync(join(checkout, 'big.html'), 'x'.repeat(1024 * 1024 + 1));
      if (process.platform !== 'win32') symlinkSync(outside, join(checkout, 'link.html'));
    });
    const items = await waitFor(main.api, 'transcript', said('There it is.'), { sessionId: id });

    const cards = toolCards(items);
    expect(cards.map((c) => c.status)).toEqual(calls.map(() => 'failed'));
    const reasons = [/outside the folders Loom shows pages from/, /outside the folders Loom shows pages from/, /gone\.html can't be read/, /big\.html is over 1 MB/, /not both/, /html, or the path/];
    reasons.forEach((reason, i) => expect(cards[i]!.output).toMatch(reason));
    expect(pages(items)).toEqual([]);
  });
});

describe('finding the local images of a page', () => {
  async function asked(html: string): Promise<string[]> {
    const paths: string[] = [];
    await embedImages(html, async (path): Promise<LocalImage> => {
      paths.push(path);
      return { mimeType: 'image/png', data: 'AAAA' };
    });
    return paths;
  }

  it('reads the src of <img> tags only', async () => {
    expect(await asked(`<IMG SRC='a.png'><img data-src="no.png" alt="x>y" src = "b &amp; c.png" /><img src="my%20shot.png"><img src="100%.png"><img src="/tmp/d.png"><img src="C:\\e.png"><img src="file:///tmp/f%20g.png"><image src="no.png"><video src="no.mp4">`)).toEqual(['a.png', 'b & c.png', 'my shot.png', '100%.png', '/tmp/d.png', 'C:\\e.png', '/tmp/f g.png']);
  });

  it('leaves web images, scripts, styles and comments alone', async () => {
    const html = '<img src="https://e.com/a.png"><img src="//e.com/a.png"><img src="data:image/png,x"><img src=""><script>x = `<img src="${u}">`</script><!-- <img src="b.png"> --><style>/* <img src="c.png"> */</style>';
    expect(await asked(html)).toEqual([]);
    expect(await embedImages(html, async () => ({ mimeType: 'image/png', data: 'AAAA' }))).toBe(html);
  });

  it('keeps its place past letters that lowercase to a longer text', async () => {
    expect(await asked(`<p>${'İ'.repeat(40)}</p><SCRIPT></SCRIPT><img src="a.png"><script>x = '<img src="no.png">'</script>`)).toEqual(['a.png']);
  });

  it('asks once for an image it cannot have', async () => {
    const paths: string[] = [];
    await embedImages('<img src="a.png"><img src="a.png">', async (path) => {
      paths.push(path);
      throw new Error('none');
    });
    expect(paths).toEqual(['a.png']);
  });

  it('stops embedding past what a page may hold', async () => {
    const big = { mimeType: 'image/png', data: 'A'.repeat(13_000_000) };
    const embedded = await embedImages('<img src="a.png"><img src="b.png"><img src="c.png">', async () => big);
    expect(embedded.match(/data:image\/png/g)).toHaveLength(2);
    expect(embedded.match(/data:image\/svg/g)).toHaveLength(1);
  });
});

describe('the addresses a page may not reach', () => {
  it.each(['localhost', 'app.localhost', 'LOCALHOST.', 'nas', 'printer.local', 'db.internal', '127.0.0.1', '10.1.2.3', '172.31.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '[::1]', '[::]', '[fd00::1]', '[fe80::1]', '[::ffff:127.0.0.1]', '[::ffff:7f00:1]'])('%s is private', (host) => {
    expect(isPrivateHost(host)).toBe(true);
  });
  it.each(['cdn.jsdelivr.net', 'example.com', '8.8.8.8', '172.32.0.1', '[2606:4700::1111]', 'localhost.example.com'])('%s is public', (host) => {
    expect(isPrivateHost(host)).toBe(false);
  });
});
