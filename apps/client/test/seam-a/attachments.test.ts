import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { Attachments } from '../../src/main/sessions/attachments';
import { git, ManualClock, startMain, tempDir, tempMachine, waitFor, type AcpTurn, type Machine } from './harness';
import { MAX_ATTACHMENT_BYTES, type EnvironmentStatus, type Session } from '../../src/shared/api';

const ready = (envs: EnvironmentStatus[]) => envs.find((e) => e.id === 'native')?.agents?.some((a) => a.state === 'ready') === true;
const signedIn = [{ id: 'anthropic', name: 'Anthropic', connections: [{ type: 'api' }] }];

function machineWith(turns: AcpTurn[], acp: { images?: boolean } = {}): { machine: Machine; checkout: string } {
  const machine = tempMachine();
  machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, acp: { turns, ...acp } });
  return { machine, checkout: machine.gitRepo('billing-api') };
}

async function withProject(machine: Machine, checkout: string, userDataDir?: string) {
  const main = await startMain({ machine, userDataDir });
  await waitFor(main.api, 'environments', ready);
  const project = await main.api.invoke('projects.link', { path: checkout });
  return { main, project };
}

const session = (id: number, check: (s: Session) => boolean) => (sessions: Session[]) => {
  const found = sessions.find((s) => s.id === id);
  return !!found && check(found);
};

const copiesOf = (machine: Machine) =>
  join(machine.home, ...(process.platform === 'win32' ? ['AppData/Local'] : process.platform === 'darwin' ? ['Library/Caches'] : ['.cache']), 'loom/attachments');

const bytes = (text: string) => new TextEncoder().encode(text);
const sha256 = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex');

function prompts(machine: Machine): Array<Array<Record<string, unknown>>> {
  return machine
    .acpMessages()
    .filter((m) => m.message.method === 'session/prompt')
    .map((m) => m.message.params!.prompt as Array<Record<string, unknown>>);
}

describe('attachments', () => {
  it('stores a file attached to the first prompt by content hash, and links the agent to a copy in its Environment', async () => {
    const { machine, checkout } = machineWith([{ chunks: ['Read it.'] }]);
    const userDataDir = tempDir('loom-attachments-');
    const { main, project } = await withProject(machine, checkout, userDataDir);
    const content = 'timeout: 30s\n';

    const { id } = await main.api.invoke('sessions.create', {
      projectId: project.id,
      workingCopy: 'checkout',
      prompt: 'Why does this time out?',
      attachments: [{ name: 'config.yaml', data: bytes(content) }],
    });

    const items = await waitFor(main.api, 'transcript', (list) => list.some((i) => i.kind === 'agent'), { sessionId: id });
    const attachment = { name: 'config.yaml', mimeType: 'application/yaml', size: content.length, hash: sha256(content) };
    expect(items[0]).toEqual({ kind: 'user', at: expect.any(Number), id: 0, text: 'Why does this time out?', attachments: [attachment] });
    expect(readFileSync(join(userDataDir, 'attachments', String(id), `${attachment.hash}.yaml`), 'utf8')).toBe(content);

    await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting'));
    const [prompt] = prompts(machine);
    expect(prompt).toEqual([
      { type: 'text', text: 'Why does this time out?' },
      { type: 'resource_link', name: 'config.yaml', uri: expect.stringMatching(/^file:\/\//), mimeType: 'application/yaml', size: content.length },
    ]);
    const copy = fileURLToPath(prompt![1]!.uri as string);
    expect(basename(copy)).toBe('config.yaml');
    expect(readFileSync(copy, 'utf8')).toBe(content);
  });

  it('sends an image inline to an agent that takes images, naming its copy in the Environment', async () => {
    const { machine, checkout } = machineWith([{ chunks: ['A red dot.'] }], { images: true });
    const { main, project } = await withProject(machine, checkout);
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

    const { id } = await main.api.invoke('sessions.create', {
      projectId: project.id,
      workingCopy: 'checkout',
      prompt: 'What is this?',
      attachments: [{ name: 'screenshot.png', mimeType: 'image/png', data: png }],
    });

    await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting'));
    const [prompt] = prompts(machine);
    expect(prompt).toEqual([
      { type: 'text', text: 'What is this?' },
      { type: 'image', mimeType: 'image/png', data: Buffer.from(png).toString('base64'), uri: expect.stringMatching(/\/screenshot\.png$/) },
    ]);
    expect(new Uint8Array(readFileSync(fileURLToPath(prompt![1]!.uri as string)))).toEqual(png);
  });

  it('puts each attachment right after its first reference in the prompt, and the rest at the end', async () => {
    const { machine, checkout } = machineWith([{ chunks: ['Two errors.'] }], { images: true });
    const { main, project } = await withProject(machine, checkout);
    const first = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1]);
    const second = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 2]);

    const { id } = await main.api.invoke('sessions.create', {
      projectId: project.id,
      workingCopy: 'checkout',
      prompt: 'The error: [image.png] then after a reload: [image-2.png]',
      attachments: [
        { name: 'notes.txt', data: bytes('notes') },
        { name: 'image-2.png', mimeType: 'image/png', data: second },
        { name: 'image.png', mimeType: 'image/png', data: first },
      ],
    });

    await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting'));
    expect(prompts(machine)[0]).toEqual([
      { type: 'text', text: 'The error: [image.png]' },
      { type: 'image', mimeType: 'image/png', data: Buffer.from(first).toString('base64'), uri: expect.stringMatching(/\/image\.png$/) },
      { type: 'text', text: ' then after a reload: [image-2.png]' },
      { type: 'image', mimeType: 'image/png', data: Buffer.from(second).toString('base64'), uri: expect.stringMatching(/\/image-2\.png$/) },
      { type: 'resource_link', name: 'notes.txt', uri: expect.any(String), mimeType: 'text/plain', size: 5 },
    ]);
  });

  it('takes a reply that is only an attachment', async () => {
    const { machine, checkout } = machineWith([{ chunks: ['Send the log.'] }, { chunks: ['Found it.'] }]);
    const { main, project } = await withProject(machine, checkout);
    const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'It crashes' });
    await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting'));

    await main.api.invoke('sessions.send', { id, prompt: '  ', attachments: [{ name: 'crash.log', data: bytes('panic\n') }] });

    await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting' && prompts(machine).length === 2));
    expect(prompts(machine)[1]).toEqual([{ type: 'resource_link', name: 'crash.log', uri: expect.any(String), mimeType: 'text/plain', size: 6 }]);
    const items = await waitFor(main.api, 'transcript', (list) => list.length === 4, { sessionId: id });
    expect(items[2]).toEqual({ kind: 'user', at: expect.any(Number), id: 2, text: '', attachments: [{ name: 'crash.log', mimeType: 'text/plain', size: 6, hash: sha256('panic\n') }] });
  });

  it('keeps the attachments of a queued message, across a restart, and sends them with it', async () => {
    const { machine, checkout } = machineWith([{ chunks: ['Working on it.'], hold: 'first' }]);
    const userDataDir = tempDir('loom-attachments-');
    const { main, project } = await withProject(machine, checkout, userDataDir);
    const first = { name: 'schema.sql', mimeType: 'application/octet-stream', size: 9, hash: sha256('create;\n\n') };
    const { id } = await main.api.invoke('sessions.create', {
      projectId: project.id,
      workingCopy: 'checkout',
      prompt: 'Refactor billing',
      attachments: [{ name: 'schema.sql', data: bytes('create;\n\n') }],
    });
    await waitFor(main.api, 'transcript', (list) => list.some((i) => i.kind === 'agent'), { sessionId: id });
    const attachment = { name: 'design.md', mimeType: 'text/markdown', size: 7, hash: sha256('# Plan\n') };

    await main.api.invoke('sessions.send', { id, prompt: 'Follow this', attachments: [{ name: 'design.md', data: bytes('# Plan\n') }] });

    const queued = await waitFor(main.api, 'sessions', session(id, (s) => !!s.queue));
    expect(queued.find((s) => s.id === id)!.queue).toEqual([{ id: expect.any(Number), text: 'Follow this', attachments: [attachment] }]);
    await main.close();

    const again = await startMain({ machine, userDataDir });
    await waitFor(again.api, 'environments', ready);
    const [restarted] = (await again.api.invoke('sessions.list')).filter((s) => s.id === id);
    expect(restarted!.queue).toEqual([{ id: expect.any(Number), text: 'Follow this', attachments: [attachment] }]);
    const [sent] = await waitFor(again.api, 'transcript', (list) => list.length > 0, { sessionId: id });
    expect(sent).toEqual({ kind: 'user', at: expect.any(Number), id: 0, text: 'Refactor billing', attachments: [first] });
    expect(readFileSync(join(userDataDir, 'attachments', String(id), `${attachment.hash}.md`), 'utf8')).toBe('# Plan\n');
  });

  it("keeps nothing of a reply's attachments when the Session can't take it", async () => {
    const { machine, checkout } = machineWith([{ chunks: ['Done.'] }]);
    const userDataDir = tempDir('loom-attachments-');
    const { main, project } = await withProject(machine, checkout, userDataDir);
    const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Hi' });
    await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting'));
    await main.api.invoke('projects.remove', { id: project.id });

    await expect(main.api.invoke('sessions.send', { id, prompt: 'More', attachments: [{ name: 'late.txt', data: bytes('late') }] })).rejects.toThrow("can't be reopened");

    expect(existsSync(join(userDataDir, 'attachments', String(id)))).toBe(false);
  });

  it("undoes the Session, its worktree and its new branch, when its attachments can't be kept", async () => {
    const machine = tempMachine();
    machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, acp: { turns: [] } });
    const checkout = machine.gitClone(machine.gitOrigin('billing-api'), 'billing-api');
    const userDataDir = tempDir('loom-attachments-');
    writeFileSync(join(userDataDir, 'attachments'), '');
    const { main, project } = await withProject(machine, checkout, userDataDir);

    await expect(
      main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'worktree', branch: 'loom/import', prompt: 'Import', attachments: [{ name: 'rows.csv', data: bytes('a\n') }] }),
    ).rejects.toThrow('could not keep the attachments');

    expect(await main.api.invoke('sessions.list')).toEqual([]);
    expect(git(checkout, 'worktree', 'list', '--porcelain').match(/^worktree /gm)).toHaveLength(1);
    expect(git(checkout, 'branch', '--list', 'loom/import')).toBe('');
  });

  it('links the agent to a big image rather than sending it inline, so a provider never refuses it', async () => {
    const { machine, checkout } = machineWith([{ chunks: ['Big.'] }], { images: true });
    const { main, project } = await withProject(machine, checkout);
    const image = new Uint8Array(4 * 1024 * 1024).map((_, i) => i % 251);

    const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Look', attachments: [{ name: 'big.png', data: image }] });

    await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting' && s.waitingReason === 'finished'));
    const [, block] = prompts(machine)[0]!;
    expect(block).toEqual({ type: 'resource_link', name: 'big.png', uri: expect.stringMatching(/\/big\.png$/), mimeType: 'image/png', size: image.byteLength });
    expect(sha256(readFileSync(fileURLToPath(block!.uri as string)))).toBe(sha256(image));
  });

  it('attaches a file by its path, copying it without the renderer reading it', async () => {
    const { machine, checkout } = machineWith([{ chunks: ['Read it.'] }]);
    const userDataDir = tempDir('loom-attachments-');
    const { main, project } = await withProject(machine, checkout, userDataDir);
    const original = join(tempDir('loom-picked-'), 'dump.sql');
    const content = 'insert into invoices values (1);\n'.repeat(1000);
    writeFileSync(original, content);

    const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Load it', attachments: [{ name: 'dump.sql', path: original }] });

    await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting'));
    expect(readFileSync(join(userDataDir, 'attachments', String(id), `${sha256(content)}.sql`), 'utf8')).toBe(content);
    const [, block] = prompts(machine)[0]!;
    expect(block).toMatchObject({ type: 'resource_link', name: 'dump.sql', size: content.length });
    const copy = fileURLToPath(block!.uri as string);
    expect(copy).toBe(join(copiesOf(machine), String(id), sha256(content), 'dump.sql'));
    expect(readFileSync(copy, 'utf8')).toBe(content);
  });

  it('removes the copies in the Environment with the Session', async () => {
    const { machine, checkout } = machineWith([{ chunks: ['Read it.'] }]);
    const { main, project } = await withProject(machine, checkout);
    const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Look', attachments: [{ name: 'a.txt', data: bytes('a') }] });
    await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting'));
    const copies = join(copiesOf(machine), String(id));
    expect(existsSync(copies)).toBe(true);

    await main.api.invoke('sessions.delete', { id });

    await waitFor(main.api, 'sessions', (list) => !list.some((s) => s.id === id));
    expect(existsSync(copies)).toBe(false);
  });

  it("gives back an attachment's content, to preview it", async () => {
    const { machine, checkout } = machineWith([{ chunks: ['A red dot.'] }]);
    const { main, project } = await withProject(machine, checkout);
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    const { id } = await main.api.invoke('sessions.create', {
      projectId: project.id,
      workingCopy: 'checkout',
      prompt: 'What is this?',
      attachments: [{ name: 'Screenshot.PNG', data: png }, { name: 'huge.png', data: new Uint8Array(10 * 1024 * 1024 + 1) }],
    });

    expect(new Uint8Array(await main.api.invoke('sessions.attachment', { id, name: 'Screenshot.PNG', hash: sha256(png) }))).toEqual(png);

    const huge = sha256(new Uint8Array(10 * 1024 * 1024 + 1));
    await expect(main.api.invoke('sessions.attachment', { id, name: 'huge.png', hash: huge })).rejects.toThrow('too big to preview');
    await expect(main.api.invoke('sessions.attachment', { id, name: 'gone.png', hash: sha256('gone') })).rejects.toThrow('no longer has "gone.png"');
    await expect(main.api.invoke('sessions.attachment', { id, name: 'loom.db', hash: '../../loom' })).rejects.toThrow('no longer has "loom.db"');
    await expect(main.api.invoke('sessions.attachment', { id: id + 1, name: 'Screenshot.PNG', hash: sha256(png) })).rejects.toThrow();
  });

  it('turns down what it cannot attach', async () => {
    const { machine, checkout } = machineWith([]);
    const { main, project } = await withProject(machine, checkout);
    const create = (attachments: unknown) =>
      main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Look', attachments: attachments as never });

    await expect(create(Array.from({ length: 11 }, (_, i) => ({ name: `${i}.txt`, data: bytes('x') })))).rejects.toThrow('at most 10 attachments');
    const picked = tempDir('loom-picked-');
    const huge = join(picked, 'huge.bin');
    writeFileSync(huge, '');
    truncateSync(huge, 1024 * 1024 * 1024 + 1);
    await expect(create([{ name: 'huge.bin', path: huge }])).rejects.toThrow('"huge.bin" is over 1 GB');
    await expect(create([{ name: 'pasted.png', data: new Uint8Array(32 * 1024 * 1024 + 1) }])).rejects.toThrow('"pasted.png" is over 32 MB');
    await expect(create([{ name: 'picked', path: picked }])).rejects.toThrow('"picked" is not a file');
    await expect(create([{ name: 'gone.txt', path: join(picked, 'gone.txt') }])).rejects.toThrow('"gone.txt" is not a file');
    await expect(create([{ name: 'relative.txt', path: 'relative.txt' }])).rejects.toThrow('"relative.txt" is not a file');
    await expect(create([{ name: '', data: bytes('x') }])).rejects.toThrow('needs a file name');
    await expect(create([{ name: 'empty.txt' }])).rejects.toThrow('no content');
    expect(await main.api.invoke('sessions.list')).toEqual([]);
  });
});

const unix = describe.skipIf(process.platform === 'win32');

unix('attachments in a WSL distro', () => {
  async function inDistro(turns: AcpTurn[]) {
    const machine = tempMachine();
    machine.installWsl(['Ubuntu']);
    machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, acp: { turns } });
    const checkout = machine.gitClone(machine.gitOrigin('billing-api', 'main'), 'billing-api');
    const main = await startMain({ machine });
    await waitFor(main.api, 'environments', (envs) => envs.some((e) => e.id === 'wsl:Ubuntu'));
    const project = await main.api.invoke('projects.link', { path: checkout, environmentId: 'wsl:Ubuntu' });
    return { machine, main, project, home: machine.distroHome('Ubuntu') };
  }

  it('uploads a file of many chunks into the distro, whole', async () => {
    const { machine, main, project, home } = await inDistro([{ chunks: ['Read it.'] }]);
    const original = join(tempDir('loom-picked-'), 'trace.bin');
    const content = Buffer.from(new Uint8Array(2.5 * 1024 * 1024).map((_, i) => (i * 7) % 256));
    writeFileSync(original, content);

    const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Look', attachments: [{ name: 'trace.bin', path: original }] });

    await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting'));
    const copy = fileURLToPath(prompts(machine)[0]![1]!.uri as string);
    expect(copy).toBe(`${home}/.cache/loom/attachments/${id}/${sha256(content)}/trace.bin`);
    expect(sha256(readFileSync(copy))).toBe(sha256(content));
  });

  it('sends nothing again of a file already in the distro', async () => {
    const { machine, main, project } = await inDistro([{ chunks: ['One.'] }, { chunks: ['Two.'] }]);
    const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Look', attachments: [{ name: 'a.log', data: bytes('panic\n') }] });
    await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting'));
    const copy = fileURLToPath(prompts(machine)[0]![1]!.uri as string);
    const first = statSync(copy);

    await main.api.invoke('sessions.send', { id, prompt: 'Again', attachments: [{ name: 'a.log', data: bytes('panic\n') }] });

    await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting' && prompts(machine).length === 2));
    expect(fileURLToPath(prompts(machine)[1]![1]!.uri as string)).toBe(copy);
    expect(statSync(copy).ino).toBe(first.ino);
  });
});

describe('an upload', () => {
  it('is written only to a file of its own, and is gone at the next start', async () => {
    const userDataDir = tempDir('loom-uploads-');
    const main = await startMain({ userDataDir });
    const { path } = await main.api.invoke('attachments.upload', { offset: 0, data: bytes('Hello') });
    await main.api.invoke('attachments.upload', { path, offset: 5, data: bytes(' there') });
    expect(readFileSync(path, 'utf8')).toBe('Hello there');

    const elsewhere = join(tempDir('loom-elsewhere-'), 'notes.txt');
    writeFileSync(elsewhere, 'mine');
    for (const refused of [elsewhere, join(path, '..', '..', 'loom.db'), join(path, '..', 'notes.txt')]) {
      await expect(main.api.invoke('attachments.upload', { path: refused, offset: 0, data: bytes('x') })).rejects.toThrow('not an upload');
    }
    expect(readFileSync(elsewhere, 'utf8')).toBe('mine');
    await expect(main.api.invoke('attachments.upload', { path, offset: MAX_ATTACHMENT_BYTES, data: bytes('x') })).rejects.toThrow('An attachment is at most');

    await main.close();
    await startMain({ userDataDir });
    expect(existsSync(path)).toBe(false);
  });

  it('left unfinished is removed after half an hour with no upload going on', async () => {
    const clock = new ManualClock();
    const attachments = new Attachments(tempDir('loom-uploads-'), clock);
    const { path } = await attachments.upload({ offset: 0, data: bytes('Hello') });
    clock.advance(20 * 60_000);
    const { path: next } = await attachments.upload({ offset: 0, data: bytes('Slow') });
    clock.advance(20 * 60_000);
    expect([path, next].map((file) => existsSync(file))).toEqual([true, true]);
    clock.advance(10 * 60_000);
    await vi.waitFor(() => expect([path, next].map((file) => existsSync(file))).toEqual([false, false]));
    await attachments.upload({ offset: 0, data: bytes('Again') });
    attachments.close();
    expect(clock.nextDue()).toBeUndefined();
  });
});

describe('@-mentions', () => {
  it("lists the working copy's tracked and untracked files, leaving out what git ignores", async () => {
    const { machine, checkout } = machineWith([{ chunks: ['Done.'] }]);
    mkdirSync(join(checkout, 'src'));
    machine.commit(checkout, 'src/billing.ts', 'export {};\n');
    machine.commit(checkout, '.gitignore', 'dist/\n');
    writeFileSync(join(checkout, 'notes.md'), 'draft\n');
    mkdirSync(join(checkout, 'dist'));
    writeFileSync(join(checkout, 'dist', 'billing.js'), '');
    const { main, project } = await withProject(machine, checkout);
    const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Hi' });

    const files = await main.api.invoke('sessions.files', { id });

    expect(files).toContain('src/billing.ts');
    expect(files).toContain('notes.md');
    expect(files).toContain('.gitignore');
    expect(files.some((f) => f.startsWith('dist/'))).toBe(false);
    expect(await main.api.invoke('projects.files', { id: project.id })).toEqual(files);
  });

  it('lists the files git has on a branch, for a new worktree starting from it', async () => {
    const { machine, checkout } = machineWith([]);
    machine.commit(checkout, 'README.md', 'hi\n');
    git(checkout, 'switch', '--quiet', '-c', 'spike');
    machine.commit(checkout, 'spike.ts', 'export {};\n');
    git(checkout, 'switch', '--quiet', '-');
    writeFileSync(join(checkout, 'local.txt'), 'not committed\n');
    const { main, project } = await withProject(machine, checkout);

    expect(await main.api.invoke('projects.files', { id: project.id, ref: 'spike' })).toEqual(expect.arrayContaining(['README.md', 'spike.ts']));
    expect(await main.api.invoke('projects.files', { id: project.id, ref: 'spike' })).not.toContain('local.txt');
    expect(await main.api.invoke('projects.files', { id: project.id })).not.toContain('spike.ts');
    await expect(main.api.invoke('projects.files', { id: project.id, ref: 'no-such-branch' })).rejects.toThrow("Couldn't list");
  });
});
