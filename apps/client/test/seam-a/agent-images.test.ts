import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AgentAttachment, EnvironmentStatus, TranscriptItem } from '../../src/shared/api';
import { SESSION_INSTRUCTIONS } from '../../src/main/sessions/session-instructions';
import { DEFAULT_INSTRUCTIONS } from './nested-sessions';
import { startMain, tempDir, tempMachine, waitFor, type AcpTurn } from './harness';

type Chunk = NonNullable<AcpTurn['chunks']>[number];
type Agent = Extract<TranscriptItem, { kind: 'agent' }>;

const PNG = Buffer.from('89504e470d0a1a0a00000001', 'hex');
const ready = (envs: EnvironmentStatus[]) => envs.find((e) => e.id === 'native')?.agents?.some((a) => a.state === 'ready') === true;
const attach = (args: Record<string, unknown>): Chunk => ({ loomTool: { name: 'show_image', arguments: args } });
const answers = (items: TranscriptItem[]) => items.filter((i): i is Agent => i.kind === 'agent');
const attached = (items: TranscriptItem[]) => answers(items).flatMap((i) => i.attachments ?? []);
const toolCards = (items: TranscriptItem[]) => items.flatMap((i) => (i.kind === 'tool' && i.title === 'loom_show_image' ? [{ status: i.status, output: i.output }] : []));

async function ran(turns: AcpTurn[], prepare: (checkout: string) => void = () => {}) {
  const machine = tempMachine();
  machine.installOpencode({ version: 'opencode v2.1.4', integrations: [{ id: 'anthropic', name: 'Anthropic', connections: [{ type: 'api' }] }], acp: { turns } });
  const checkout = machine.gitRepo('web-app');
  prepare(checkout);
  const main = await startMain({ machine, userDataDir: tempDir('loom-agent-images-') });
  await waitFor(main.api, 'environments', ready);
  const project = await main.api.invoke('projects.link', { path: checkout });
  const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Restyle the home page' });
  const settled = () => waitFor(main.api, 'sessions', (list) => list.some((s) => s.id === id && s.status === 'waiting'));
  return { machine, main, id, checkout, settled };
}

function shoot(checkout: string, path: string, content: Buffer = PNG): void {
  mkdirSync(join(checkout, path, '..'), { recursive: true });
  writeFileSync(join(checkout, path), content);
}

describe("a Session's agent", () => {
  it('is told the user sees its images only when it shows them, not their paths', async () => {
    const { machine, settled } = await ran([{ chunks: ['On it.'] }]);
    await settled();

    const [opened] = machine.acpMessages().filter((m) => m.message.method === 'session/new');
    const env = (opened!.message.params!.mcpServers as Array<{ env: Array<{ name: string; value: string }> }>)[0]!.env;
    expect(env.find((v) => v.name === 'LOOM_MCP_INSTRUCTIONS')?.value).toBe(DEFAULT_INSTRUCTIONS);
    expect(SESSION_INSTRUCTIONS).toContain('show_image');
  });
});

describe('an image the agent attaches', () => {
  it('shows under the answer it ends its turn on, as the file was when attached', async () => {
    const retaken = Buffer.concat([PNG, Buffer.from('retaken')]);
    let checkoutOf = '';
    const { machine, main, id, settled } = await ran(
      [
        {
          chunks: [
            'Taking screenshots.',
            attach({ path: 'shots/home.png', caption: 'Home, light' }),
            { hold: 'retake' },
            attach({ path: 'shots/home.png' }),
            'The home page is restyled.',
          ],
        },
      ],
      (checkout) => {
        checkoutOf = checkout;
        shoot(checkout, 'shots/home.png');
      },
    );
    await waitFor(main.api, 'transcript', (items) => toolCards(items).length === 1 && toolCards(items)[0]!.status === 'completed', { sessionId: id });
    shoot(checkoutOf, 'shots/home.png', retaken);
    machine.release('retake');
    await settled();
    const items = await waitFor(main.api, 'transcript', (list) => attached(list).length === 2, { sessionId: id });

    const [first, answer] = answers(items);
    expect(first!.attachments).toBeUndefined();
    expect(answer).toMatchObject({ text: 'The home page is restyled.' });
    expect(answer!.attachments).toMatchObject([
      { name: 'home.png', mimeType: 'image/png', size: PNG.length, path: 'shots/home.png', caption: 'Home, light' },
      { name: 'home.png', mimeType: 'image/png', size: retaken.length, path: 'shots/home.png' },
    ]);
    expect(toolCards(items)[0]!.output).toContain('home.png');
    const read = (index: number) => main.api.invoke('sessions.agentImage', { id, itemId: answer!.id, index });
    expect(Buffer.from(await read(0))).toEqual(PNG);
    expect(Buffer.from(await read(1))).toEqual(retaken);
  });

  it('is refused, saying why, when it is no image or outside the working copy and the temp directory', async () => {
    const outside = process.platform === 'win32' ? join(tempDir('loom-elsewhere-'), 'secret.png') : '/etc/hosts';
    if (process.platform === 'win32') writeFileSync(outside, PNG);
    const { main, id, settled } = await ran([{ chunks: [attach({ path: 'README.md' }), attach({ path: outside }), attach({ path: 'gone.png' }), attach({}), attach({ path: 'big.png' }), 'Done.'] }], (checkout) => {
      writeFileSync(join(checkout, 'README.md'), '# Web app');
      writeFileSync(join(checkout, 'big.png'), Buffer.concat([PNG, Buffer.alloc(10 * 1024 * 1024)]));
    });
    await settled();
    const items = await waitFor(main.api, 'transcript', (list) => toolCards(list).length === 5 && toolCards(list).every((c) => c.status !== 'running'), { sessionId: id });

    const cards = toolCards(items);
    expect(cards.map((c) => c.status)).toEqual(['failed', 'failed', 'failed', 'failed', 'failed']);
    expect(cards[0]!.output).toMatch(/README\.md is not an image/);
    expect(cards[1]!.output).toMatch(/outside the folders Loom shows images from: the working copy and the temp directory./);
    expect(cards[2]!.output).toMatch(/gone\.png/);
    expect(cards[3]!.output).toMatch(/Give the image's path/);
    expect(cards[4]!.output).toMatch(/big\.png is over 10 MB/);
    expect(attached(items)).toEqual([]);
  });

  it('shows as unavailable once its copy is gone', async () => {
    const { machine, main, id, settled } = await ran([{ chunks: [attach({ path: 'shots/home.png' }), 'Done.'] }], (checkout) => shoot(checkout, 'shots/home.png'));
    await settled();
    const items = await waitFor(main.api, 'transcript', (list) => attached(list).length === 1, { sessionId: id });
    const answer = answers(items).at(-1)!;

    rmSync(join(machine.home, ...(process.platform === 'win32' ? ['AppData/Local'] : process.platform === 'darwin' ? ['Library/Caches'] : ['.cache']), 'loom/attachments'), { recursive: true, force: true });

    await expect(main.api.invoke('sessions.agentImage', { id, itemId: answer.id, index: 0 })).rejects.toThrow(/no longer/);
  });
});

describe('a Markdown image in the agent text', () => {
  it('is filed and listed with its message, when it is in the working copy', async () => {
    const { main, id, settled } = await ran(
      [{ chunks: ['Before: ![Old home](shots/old%20home.png)\n\n```md\n![Not this](shots/code.png)\n```\n', 'After: ![New home](<shots/new home.png>) ![Logo](https://example.com/logo.png) ![Missing](shots/none.png)'] }],
      (checkout) => {
        shoot(checkout, 'shots/old home.png');
        shoot(checkout, 'shots/new home.png', Buffer.concat([PNG, Buffer.from('new')]));
        shoot(checkout, 'shots/code.png');
      },
    );
    await settled();
    const items = await waitFor(main.api, 'transcript', (list) => attached(list).length === 2, { sessionId: id });

    expect(attached(items)).toMatchObject([
      { name: 'old home.png', path: 'shots/old home.png', caption: 'Old home', inline: true },
      { name: 'new home.png', path: 'shots/new home.png', caption: 'New home', inline: true },
    ]);
  });
});

describe('an image block in the agent message', () => {
  it('is kept by the Client and listed with the answer', async () => {
    const { main, id, settled } = await ran([{ chunks: ['Here is the chart.', { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'image', mimeType: 'image/png', data: PNG.toString('base64') } } }] }]);
    await settled();
    const items = await waitFor(main.api, 'transcript', (list) => attached(list).length === 1, { sessionId: id });
    const answer = answers(items).at(-1)!;

    expect(answer.attachments).toMatchObject([{ name: 'image-1.png', mimeType: 'image/png', size: PNG.length, kept: true }] satisfies Partial<AgentAttachment>[]);
    expect(Buffer.from(await main.api.invoke('sessions.agentImage', { id, itemId: answer.id, index: 0 }))).toEqual(PNG);
  });
});
