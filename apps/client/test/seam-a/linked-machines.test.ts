import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ready, signedIn, startMain, tempDir, tempMachine, waitFor, waitingOn, type AcpTurn, type MainHarness, type Machine } from './harness';
import { now, said } from './looms-at-work';
import { InProcessLinks } from './in-process-links';
import { FakeMain } from '../seam-b/fake-main';
import type { LoomApi, Project, Session, TranscriptItem } from '../../src/shared/api';
import { idOnMachine, nameOnMachine } from '../../src/shared/machine-ids';
import type { SessionPanels } from '../../src/shared/panels';

const WORKSTATION = 3;
const MINUTE = 60_000;
const here = (ownId: number) => idOnMachine(WORKSTATION, ownId);
const envHere = (ownId: string) => nameOnMachine(WORKSTATION, ownId);

const question = { elicit: { message: 'Which color?', requestedSchema: { type: 'object', properties: { q0: { type: 'string', title: 'Color' } }, required: [] } } };

interface RunningLoom {
  main: MainHarness;
  machine: Machine;
  checkout: string;
  project: Project;
}

async function loomWith(turns: AcpTurn[], linkedLooms?: InProcessLinks): Promise<RunningLoom> {
  const machine = tempMachine();
  machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, acp: { turns } });
  const checkout = machine.gitRepo('billing-api');
  const main = await startMain({ machine, linkedLooms });
  await waitFor(main.ownApi, 'environments', ready);
  return { main, machine, checkout, project: await main.ownApi.invoke('projects.link', { path: checkout }) };
}

async function linkedLooms({ laptop = [], workstation = [] }: { laptop?: AcpTurn[]; workstation?: AcpTurn[] }) {
  const links = new InProcessLinks();
  const other = await loomWith(workstation);
  const own = await loomWith(laptop, links);
  links.link(WORKSTATION, 'Workstation', other.main.ownApi);
  return { links, own, other, api: own.main.api };
}

const start = (api: LoomApi, projectId: number, prompt: string) => api.invoke('sessions.create', { projectId, workingCopy: 'checkout', prompt });

describe('the Sessions of two linked machines whose ids are the same', () => {
  it('list side by side, and each opens its own conversation', async () => {
    const { own, other, api } = await linkedLooms({ laptop: [{ chunks: ['From the laptop'] }], workstation: [{ chunks: ['From the workstation'] }] });
    const local = await start(own.main.ownApi, own.project.id, 'Fix it here');
    const linked = await start(other.main.ownApi, other.project.id, 'Fix it there');
    expect(linked.id).toBe(local.id);
    await waitFor(own.main.ownApi, 'sessions', waitingOn(local.id, 'finished'));
    await waitFor(api, 'sessions', waitingOn(here(linked.id), 'finished'));

    expect((await api.invoke('sessions.list')).map((s) => [s.id, s.projectId, s.title])).toEqual([
      [local.id, own.project.id, 'Fix it here'],
      [here(linked.id), here(other.project.id), 'Fix it there'],
    ]);
    expect((await api.invoke('projects.list')).map((p) => [p.id, p.checkout])).toEqual([
      [own.project.id, own.project.checkout],
      [here(other.project.id), { ...other.project.checkout, environmentId: envHere('native') }],
    ]);
    expect((await api.invoke('environments.list')).map((e) => e.id)).toEqual(['native', envHere('native')]);
    expect(now(api, 'transcript', { sessionId: local.id })).toEqual(now(own.main.ownApi, 'transcript', { sessionId: local.id }));
    expect(now(api, 'transcript', { sessionId: here(linked.id) }).filter((i) => i.kind === 'agent')).toMatchObject([{ text: 'From the workstation' }]);
    expect(now(api, 'machinesInView')).toEqual([{ number: WORKSTATION, name: 'Workstation', reconnecting: false }]);
  });

  it('take prompts, names, pins and archiving on the machine that owns them only', async () => {
    const { own, other, api } = await linkedLooms({ laptop: [{ chunks: ['Local'] }], workstation: [{ chunks: ['Hello'] }, { chunks: ['Again'] }] });
    const local = await start(own.main.ownApi, own.project.id, 'Fix it here');
    await waitFor(own.main.ownApi, 'sessions', waitingOn(local.id, 'finished'));

    const linked = await start(api, here(other.project.id), 'Fix it there');
    expect(linked).toMatchObject({ projectId: here(other.project.id), title: 'Fix it there' });
    await waitFor(api, 'transcript', said('Hello'), { sessionId: linked.id });
    await waitFor(api, 'sessions', waitingOn(linked.id, 'finished'));
    await api.invoke('sessions.send', { id: linked.id, prompt: 'And now?' });
    await waitFor(api, 'transcript', said('Again'), { sessionId: linked.id });
    await waitFor(api, 'sessions', waitingOn(linked.id, 'finished'));
    await api.invoke('sessions.rename', { id: linked.id, title: 'Renamed' });
    await api.invoke('sessions.pin', { id: linked.id, pinned: true });
    await api.invoke('sessions.setUnread', { id: linked.id, unread: true });
    expect(now(other.main.ownApi, 'sessions')).toMatchObject([{ title: 'Renamed', pinned: true, unread: true }]);
    expect(await api.invoke('sessions.archive', { id: linked.id })).toEqual({ archived: true });

    expect(now(other.main.ownApi, 'sessions')).toMatchObject([{ status: 'archived' }]);
    expect(now(own.main.ownApi, 'sessions')).toMatchObject([{ id: local.id, title: 'Fix it here', status: 'waiting' }]);
    expect(own.machine.acpMessages().filter((m) => m.message.method === 'session/prompt')).toHaveLength(1);
  });

  it('count the first of two answers, and refuse the second in plain words', async () => {
    const { other, api } = await linkedLooms({ workstation: [{ chunks: [question, 'Thanks'] }] });
    const { id } = await start(other.main.ownApi, other.project.id, 'Add a button');
    await waitFor(api, 'sessions', waitingOn(here(id), 'question'));
    const card = now(api, 'transcript', { sessionId: here(id) }).find((i) => i.kind === 'question')!;

    await api.invoke('sessions.answer', { id: here(id), itemId: card.id, answer: { q0: 'blue' } });

    await expect(other.main.ownApi.invoke('sessions.answer', { id, itemId: card.id, answer: { q0: 'red' } })).rejects.toMatchObject({ message: 'The agent is no longer asking this question.', expected: true });
    await expect(api.invoke('sessions.answer', { id: here(id), itemId: card.id, answer: { q0: 'red' } })).rejects.toMatchObject({ message: 'The agent is no longer asking this question.', expected: true });
    await waitFor(api, 'transcript', (list) => list.some((i) => i.kind === 'question' && i.answer?.q0 === 'blue'), { sessionId: here(id) });
  });

  it('send attached files over, whether they have a path here or only bytes, and a kept file stays on its machine', async () => {
    const { other, api } = await linkedLooms({ workstation: [{ chunks: ['Read'] }, { chunks: ['Read again'] }] });
    const path = join(tempDir('loom-linked-files-'), 'config.yaml');
    const long = 'timeout: 30s\n'.repeat(200_000);
    writeFileSync(path, long);
    const linked = await api.invoke('sessions.create', {
      projectId: here(other.project.id),
      workingCopy: 'checkout',
      prompt: 'Read these',
      attachments: [{ name: 'config.yaml', path }, { name: 'empty.txt', data: new Uint8Array() }, { name: 'note.txt', data: new TextEncoder().encode('Hi') }],
    });
    await waitFor(api, 'sessions', waitingOn(linked.id, 'finished'));

    const sent = now(api, 'transcript', { sessionId: linked.id })[0] as Extract<TranscriptItem, { kind: 'user' }>;
    expect(sent.attachments!.map(({ name, size }) => [name, size])).toEqual([['config.yaml', long.length], ['empty.txt', 0], ['note.txt', 2]]);
    expect(new TextDecoder().decode(await api.invoke('sessions.attachment', { id: linked.id, ...sent.attachments![0]! }))).toBe(long);

    const kept = await api.invoke('sessions.attachmentPath', { id: linked.id, ...sent.attachments![2]! });
    await api.invoke('sessions.send', { id: linked.id, prompt: 'Again', attachments: [{ name: 'note.txt', path: kept }] });
    await waitFor(api, 'transcript', said('Read again'), { sessionId: linked.id });
    const prompts = now(api, 'transcript', { sessionId: linked.id }).filter((i) => i.kind === 'user');
    expect(prompts[1]!.attachments).toEqual([sent.attachments![2]]);
    await expect(api.invoke('sessions.send', { id: linked.id, prompt: 'Gone', attachments: [{ name: 'gone.txt', path: `${path}.gone` }] })).rejects.toThrow('"gone.txt" is not a file to attach.');
  });

  it('notify the desktop of the machine that owns them only', async () => {
    const { own, other, api } = await linkedLooms({ workstation: [{ chunks: ['Done'] }] });
    for (const { main } of [own, other]) await main.ownApi.invoke('settings.set', { notifications: { finished: true } });

    const { id } = await start(api, here(other.project.id), 'Fix it');
    await waitFor(api, 'sessions', waitingOn(id, 'finished'));

    expect(other.main.notifications).toHaveLength(1);
    expect(own.main.notifications).toEqual([]);
    expect(now(own.main.ownApi, 'sessions')).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('open Terminals where they run', async () => {
    const { other, api } = await linkedLooms({ workstation: [{ chunks: ['Done'] }] });
    const { id } = await start(api, here(other.project.id), 'Fix it');
    await waitFor(api, 'sessions', waitingOn(id, 'finished'));

    const terminal = await api.invoke('terminals.open', { sessionId: id, cols: 80, rows: 24 });
    expect(terminal).toMatchObject({ id: here(1), sessionId: id });
    expect(now(api, 'terminals', { sessionId: id })).toEqual([terminal]);
    await api.invoke('terminals.write', { id: terminal.id, data: 'echo "[$PWD]"\r' });
    let text = '';
    await waitFor(api, 'terminalOutput', ({ data }) => (text += new TextDecoder().decode(data)).includes(`[${other.checkout}]`), { id: terminal.id });
    await api.invoke('terminals.close', { id: terminal.id });
    await waitFor(api, 'terminals', (list) => list.length === 0, { sessionId: id });
  });
});

function linkedSession(change: Partial<Session> = {}): Session {
  return { id: 1, projectId: 1, title: 'Fix it', workingCopy: { kind: 'checkout', path: '/srv/loom' }, agent: 'OpenCode', status: 'waiting', unread: false, createdAt: 1, updatedAt: 1, ...change };
}

async function linkedTo(other: FakeMain) {
  const links = new InProcessLinks();
  const main = await startMain({ linkedLooms: links });
  links.link(WORKSTATION, 'Workstation', other);
  return { links, main, api: main.api };
}

describe("a linked machine's ids", () => {
  it.each([idOnMachine(-1, 5), idOnMachine(1, 5), 1.5])('leave out a list whose id could name a Session of another machine: %s', async (id) => {
    const { main, links } = await linkedTo(new FakeMain({ sessions: [linkedSession()] }));
    links.link(WORKSTATION + 1, 'Impostor', new FakeMain({ sessions: [linkedSession({ id })] }));
    expect(now(main.api, 'sessions').map((session) => session.id)).toEqual([here(1)]);
  });

  it.each<[string, object]>([
    ['a Project without its forge', { projects: [{ id: 1, name: 'loom', color: 'blue', branchPrefix: '', checkout: { environmentId: 'native', path: '/srv/loom' } }] }],
    ['a Session without its working copy', { sessions: [{ ...linkedSession(), workingCopy: undefined }] }],
    ['no list', { sessions: { length: 1 } }],
    ['nothing in place of an item', { sessions: [null] }],
  ])('leave out a list a machine sent wrong: %s', async (_what, sent) => {
    const { main } = await linkedTo(new FakeMain(sent));
    expect(now(main.api, 'sessions')).toEqual([]);
    expect(now(main.api, 'projects')).toEqual([]);
  });

  it('are translated wherever a Session, a transcript, a Panel or a result names one', async () => {
    const other = new FakeMain(
      {
        sessions: [linkedSession({ id: 2, parentId: 1, treeId: 1, scheduleId: 4 })],
        removedProjects: [{ id: 9, name: 'gone', color: 'blue' }],
        subscriptionLimits: [{ agent: 'Claude Code', environmentId: 'native' }],
      },
      {
        'sessions.searchConversations': () => [{ id: 2, itemId: 7, words: ['fix'], excerpt: 'fix' }],
        'sessions.archive': () => ({ archived: false, unsavedWork: { uncommitted: true, unpushedCommits: 0, detached: false }, heldBack: [{ sessionId: 2, title: 'Nested', unsavedWork: { uncommitted: true, unpushedCommits: 0, detached: false } }] }),
        'projects.remove': () => ({ removed: false, unsaved: [{ sessionId: 2, title: 'Nested', unsavedWork: { uncommitted: true, unpushedCommits: 0, detached: false } }] }),
        'projects.restorable': () => ({ id: 9, name: 'gone', sessions: 1 }),
      },
    );
    const { api } = await linkedTo(other);
    const items: TranscriptItem[] = [
      { kind: 'user', id: 1, text: '', notifications: [{ sessionId: 2, title: 'Nested', kind: 'finished' }] },
      { kind: 'session-ask', id: 2, sessionId: 2, title: 'Nested', ask: { kind: 'question', id: 5, message: 'Which?', fields: [], state: 'asked' } },
      { kind: 'forked', id: 3, sessionId: 1, title: 'Source', length: 2 },
      { kind: 'agent', id: 4, text: 'Hi', streaming: false },
    ];
    other.publish('transcript', items, { sessionId: 1 });

    expect(now(api, 'sessions')).toMatchObject([{ id: here(2), projectId: here(1), parentId: here(1), treeId: here(1), scheduleId: here(4) }]);
    expect(now(api, 'removedProjects')).toMatchObject([{ id: here(9) }]);
    expect(now(api, 'subscriptionLimits')).toMatchObject([{ environmentId: envHere('native') }]);
    expect(now(api, 'transcript', { sessionId: here(1) })).toEqual([
      { ...items[0], notifications: [{ sessionId: here(2), title: 'Nested', kind: 'finished' }] },
      { ...items[1], sessionId: here(2) },
      { ...items[2], sessionId: here(1) },
      items[3],
    ]);
    expect(await api.invoke('sessions.searchConversations', { words: ['fix'], machine: WORKSTATION })).toMatchObject([{ id: here(2), itemId: 7 }]);
    expect(other.calls('sessions.searchConversations')).toEqual([{ words: ['fix'] }]);
    expect(await api.invoke('sessions.archive', { id: here(1) })).toMatchObject({ heldBack: [{ sessionId: here(2) }] });
    expect(await api.invoke('projects.remove', { id: here(1) })).toMatchObject({ unsaved: [{ sessionId: here(2) }] });
    expect(await api.invoke('projects.restorable', { path: '/srv/gone', environmentId: envHere('native') })).toMatchObject({ id: here(9) });
    expect(other.calls('projects.restorable')).toEqual([{ path: '/srv/gone', environmentId: 'native' }]);
  });

  it('keep the items that did not change the same objects, so that only the changes are sent on', async () => {
    const other = new FakeMain({ sessions: [linkedSession()] });
    const { api } = await linkedTo(other);
    const forked: TranscriptItem = { kind: 'forked', id: 1, sessionId: 1, title: 'Source', length: 2 };
    const seen: TranscriptItem[][] = [];
    other.publish('transcript', [forked], { sessionId: 1 });
    const stop = api.subscribe('transcript', (list) => seen.push(list), { sessionId: here(1) });

    other.publish('transcript', [forked, { kind: 'agent', id: 2, text: 'Hi', streaming: true }], { sessionId: 1 });
    stop();

    expect(seen[1]![0]).toBe(seen[0]![0]);
  });

  it('never fork a Session of one machine in a Project of another', async () => {
    const other = new FakeMain({ sessions: [linkedSession()] });
    const { api } = await linkedTo(other);

    await expect(api.invoke('sessions.start', { projectId: here(1), workingCopy: 'checkout', prompt: 'Go on', fork: { sessionId: 1, itemId: 2 } })).rejects.toThrow('of one machine in a Session on another');

    expect(other.calls('sessions.start')).toEqual([]);
  });

  it('name the Terminals in the Panels, without the Browser Panel, which stays open on its own machine', async () => {
    const other = new FakeMain({ sessions: [linkedSession({ branch: 'main' })], settings: { ...new FakeMain().value('settings'), browser: true } });
    other.publish('terminals', [{ id: 4, sessionId: 1, title: 'Terminal 1' }], { sessionId: 1 });
    const served: SessionPanels = { side: { panels: ['browser', 'changes'], shown: 'browser', open: true }, dock: { panels: ['terminal:4'], shown: 'terminal:4', open: true } };
    other.publish('panels', served, { sessionId: 1 });
    const { api } = await linkedTo(other);

    const panels = now(api, 'panels', { sessionId: here(1) });
    expect(panels).toEqual({ side: { panels: ['changes'], shown: 'changes', open: true }, dock: { panels: [`terminal:${here(4)}`], shown: `terminal:${here(4)}`, open: true } });

    await api.invoke('sessions.setPanels', { id: here(1), panels: { ...panels, side: { ...panels.side, open: false } } });
    expect(other.calls('sessions.setPanels')).toEqual([{ id: 1, panels: { side: { panels: ['browser', 'changes'], shown: 'changes', open: false }, dock: served.dock } }]);
  });

  it('drop the tab of a Terminal that ended before its machine told', async () => {
    const other = new FakeMain({ sessions: [linkedSession({ branch: 'main' })] });
    const none: SessionPanels = { side: { panels: ['changes'], shown: 'changes', open: false }, dock: { panels: [], shown: null, open: false } };
    other.publish('panels', none, { sessionId: 1 });
    const { api } = await linkedTo(other);
    now(api, 'panels', { sessionId: here(1) });
    const terminal = `terminal:${here(4)}` as const;

    await api.invoke('sessions.setPanels', { id: here(1), panels: { ...none, dock: { panels: [terminal], shown: terminal, open: true } } });
    other.publish('panels', none, { sessionId: 1 });

    expect(now(api, 'panels', { sessionId: here(1) })).toEqual(none);
  });

  it('leave the Browser Panel shown on its own machine when another area changes', async () => {
    const other = new FakeMain({ sessions: [linkedSession({ branch: 'main' })], settings: { ...new FakeMain().value('settings'), browser: true } });
    const side = { panels: ['browser' as const], shown: 'browser' as const, open: true };
    other.publish('panels', { side, dock: { panels: [], shown: null, open: false } }, { sessionId: 1 });
    const { api } = await linkedTo(other);

    const panels = now(api, 'panels', { sessionId: here(1) });
    await api.invoke('sessions.setPanels', { id: here(1), panels: { ...panels, dock: { ...panels.dock, open: true } } });

    expect(other.calls('sessions.setPanels')).toEqual([{ id: 1, panels: { side, dock: { panels: [], shown: null, open: true } } }]);
  });

  it('keep the Panels as arranged here, when the other Loom places them elsewhere', async () => {
    const other = new FakeMain({ sessions: [linkedSession({ branch: 'main' })] });
    const theirs: SessionPanels = { side: { panels: ['changes', 'skills'], shown: 'skills', open: true }, dock: { panels: [], shown: null, open: false } };
    other.publish('panels', theirs, { sessionId: 1 });
    const { api } = await linkedTo(other);
    const seen: SessionPanels[] = [];
    api.subscribe('panels', (panels) => seen.push(panels), { sessionId: here(1) });
    const arranged: SessionPanels = { side: { panels: ['changes'], shown: 'changes', open: false }, dock: { panels: ['skills'], shown: 'skills', open: true } };

    await api.invoke('sessions.setPanels', { id: here(1), panels: arranged });
    other.publish('panels', theirs, { sessionId: 1 });
    expect(seen.at(-1)).toEqual(arranged);

    other.publish('panels', { ...theirs, side: { ...theirs.side, panels: ['changes', 'skills', 'sessions'] } }, { sessionId: 1 });
    expect(seen.at(-1)).toEqual({ ...arranged, side: { ...arranged.side, panels: ['changes', 'sessions'] } });

    other.publish('panels', { ...theirs, side: { ...theirs.side, panels: ['changes'], shown: 'changes' } }, { sessionId: 1 });
    expect(seen.at(-1)).toEqual({ side: arranged.side, dock: { panels: [], shown: null, open: false } });
    expect(now(api, 'panels', { sessionId: here(1) })).toEqual(seen.at(-1));
  });

  it('name the Environment of a Merge request’s account', async () => {
    const account = { environmentId: 'native', kind: 'github' as const, host: 'github.com', user: 'ada' };
    const other = new FakeMain({}, { 'forge.issueTimeline': () => ({ entries: [] }) });
    const { api } = await linkedTo(other);

    await api.invoke('forge.issueTimeline', { account: { ...account, environmentId: envHere('native') }, repository: 'acme/shop', number: 3 });

    expect(other.calls('forge.issueTimeline')).toMatchObject([{ account, repository: 'acme/shop', number: 3 }]);
  });
});

describe('the settings of a linked machine that new Sessions follow', () => {
  it('come with its Environments: the agents it turned off, and whether it names Sessions', async () => {
    const { other, api } = await linkedLooms({});
    await other.main.ownApi.invoke('settings.setAgentOn', { agent: 'OpenCode', on: false });
    await waitFor(api, 'environments', (list) => list.find(({ id }) => id === envHere('native'))?.agentsOff?.[0] === 'OpenCode');
    expect((await api.invoke('environments.list')).find(({ id }) => id === 'native')).not.toHaveProperty('agentsOff');
    await other.main.ownApi.invoke('settings.setAgentOn', { agent: 'OpenCode', on: true });
    await other.main.ownApi.invoke('settings.set', { smartNames: { on: true, agent: 'OpenCode' } });
    await waitFor(api, 'environments', (list) => list.some(({ id, agentsOff, smartNames }) => id === envHere('native') && !agentsOff && smartNames === true));
  });

  it('are there from the start', async () => {
    const machine = tempMachine();
    machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, acp: { turns: [] } });
    const userDataDir = tempDir('loom-agents-off-');
    const first = await startMain({ machine, userDataDir });
    await waitFor(first.ownApi, 'environments', ready);
    await first.ownApi.invoke('settings.setAgentOn', { agent: 'OpenCode', on: false });
    await first.close();
    const second = await startMain({ machine, userDataDir });
    expect(now(second.ownApi, 'environments')[0]?.agentsOff).toEqual(['OpenCode']);
  });
});

describe('what a linked machine does not offer', () => {
  it('is refused in plain words, and never reaches it', async () => {
    const other = new FakeMain({ sessions: [linkedSession()] });
    const { api } = await linkedTo(other);
    const refusal = { message: "Loom can't do this from here for a Session on Workstation.", expected: true };

    await expect(api.invoke('sessions.openInEditor', { id: here(1) })).rejects.toMatchObject(refusal);
    await expect(api.invoke('sessions.openInTerminal', { id: here(1) })).rejects.toMatchObject(refusal);
    await expect(api.invoke('browser.open', { id: here(1), address: '3000' })).rejects.toMatchObject(refusal);
    expect(() => api.subscribe('browserPage', () => {}, { sessionId: here(1) })).toThrow(refusal.message);

    expect(other.invoked).toEqual([]);
  });
});

describe('a machine that drops', () => {
  const dropped = async () => {
    const other = new FakeMain({ sessions: [linkedSession()], projects: [], environments: [] });
    other.publish('transcript', [{ kind: 'agent', id: 1, text: 'Before', streaming: false }], { sessionId: 1 });
    const linked = await linkedTo(other);
    const transcripts: TranscriptItem[][] = [];
    linked.api.subscribe('transcript', (list) => transcripts.push(list), { sessionId: here(1) });
    linked.links.setLink(WORKSTATION, { state: 'offline', since: linked.main.clock.now() });
    return { ...linked, other, transcripts };
  };

  it('keeps its conversation and refuses commands, then catches up when it is back', async () => {
    const { links, api, other, transcripts } = await dropped();
    expect(now(api, 'machinesInView')).toEqual([{ number: WORKSTATION, name: 'Workstation', reconnecting: true }]);
    expect(now(api, 'sessions')).toHaveLength(1);
    await expect(api.invoke('sessions.send', { id: here(1), prompt: 'Hi' })).rejects.toMatchObject({ message: "Workstation isn't connected. Try again when it is back.", expected: true });

    other.publish('transcript', [{ kind: 'agent', id: 1, text: 'After', streaming: false }], { sessionId: 1 });
    expect(transcripts.at(-1)).toMatchObject([{ text: 'Before' }]);
    links.setLink(WORKSTATION, { state: 'connecting' });
    links.setLink(WORKSTATION, { state: 'connected' });

    expect(transcripts.at(-1)).toMatchObject([{ text: 'After' }]);
    expect(now(api, 'machinesInView')).toMatchObject([{ reconnecting: false }]);
  });

  it('hides its Sessions after a minute, even as it tries again, and shows them once it is back', async () => {
    const { links, main, api } = await dropped();
    main.clock.advance(MINUTE / 2);
    links.setLink(WORKSTATION, { state: 'connecting' });
    links.setLink(WORKSTATION, { state: 'offline', since: main.clock.now() });
    main.clock.advance(MINUTE / 2 - 1);
    expect(now(api, 'sessions')).toHaveLength(1);

    main.clock.advance(1);
    expect(now(api, 'sessions')).toEqual([]);
    expect(now(api, 'machinesInView')).toEqual([]);

    links.setLink(WORKSTATION, { state: 'connected' });
    expect(now(api, 'sessions')).toMatchObject([{ id: here(1) }]);
  });

  it('leaves the lists at once when it is unlinked, or needs an update', async () => {
    const { links, api } = await dropped();
    links.setLink(WORKSTATION, { state: 'incompatible', update: 'other' });
    expect(now(api, 'sessions')).toEqual([]);

    links.setLink(WORKSTATION, { state: 'connected' });
    expect(now(api, 'sessions')).toHaveLength(1);
    links.remove(WORKSTATION);
    expect(now(api, 'sessions')).toEqual([]);
    await expect(api.invoke('sessions.stop', { id: here(1) })).rejects.toThrow('no longer linked');
  });
});

describe('checking for changes', () => {
  it('reaches every connected machine too', async () => {
    const other = new FakeMain();
    const { api } = await linkedTo(other);

    await api.invoke('sessions.check');
    await api.invoke('projects.check');

    expect(other.invoked.map(({ command }) => command)).toEqual(['sessions.check', 'projects.check']);
  });
});

describe('a machine that is slow, or only reaches this one', () => {
  const silent: LoomApi = { invoke: () => new Promise<never>(() => {}), subscribe: () => () => {} };

  it("never delays this machine's own lists and checks", async () => {
    const links = new InProcessLinks();
    const { main, project } = await loomWith([], links);
    links.link(WORKSTATION, 'Workstation', silent);

    expect(await main.api.invoke('projects.list')).toMatchObject([{ id: project.id }]);
    expect(await main.api.invoke('sessions.list')).toEqual([]);
    expect(now(main.api, 'projects')).toMatchObject([{ id: project.id }]);
    await main.api.invoke('sessions.check');
    await main.api.invoke('projects.check');
    expect(await main.api.invoke('sessions.searchConversations', { words: ['fix'] })).toEqual([]);
  });

  it('shows nothing of a machine this one has no access to', async () => {
    const links = new InProcessLinks();
    const main = await startMain({ linkedLooms: links });
    links.link(WORKSTATION, 'Workstation', new FakeMain({ sessions: [linkedSession()] }), null);

    expect(now(main.api, 'sessions')).toEqual([]);
    expect(now(main.api, 'machinesInView')).toEqual([]);
  });

  it('keeps working when a linked Loom refuses a topic', async () => {
    const other = new FakeMain({ sessions: [linkedSession()] });
    const older: LoomApi = {
      invoke: other.invoke,
      subscribe: (topic, ...rest) => {
        if (topic === 'removedProjects') throw new Error('unknown topic');
        return other.subscribe(topic, ...rest);
      },
    };
    const links = new InProcessLinks();
    const main = await startMain({ linkedLooms: links });
    links.link(WORKSTATION, 'Workstation', older);

    expect(now(main.api, 'sessions')).toHaveLength(1);
  });
});
