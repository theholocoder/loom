import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import type { Project, Session, Subagent, TranscriptItem } from '../../src/shared/api';
import { openFromSidebar } from './sidebar';
import { FakeMain } from './fake-main';
import { fakeScrolling } from './scrolling';

afterEach(() => {
  cleanup();
  window.innerWidth = 1440;
});

const project: Project = {
  id: 1,
  name: 'billing-api',
  color: 'blue',
  defaultAgent: 'OpenCode',
  branchPrefix: 'loom',
  checkout: { environmentId: 'native', path: '/home/dev/billing-api' },
  forge: { state: 'available', checking: false, kind: 'github', repository: 'acme/billing-api' },
};
const base: Session = {
  id: 7,
  projectId: 1,
  title: 'Fix the login bug',
  workingCopy: { kind: 'checkout', path: '/home/dev/billing-api' },
  agent: 'OpenCode',
  status: 'working',
  unread: false,
  createdAt: 1,
  updatedAt: 1,
  model: 'opencode/pulse-free',
  canStopSubagents: true,
};

const explore: Subagent = { id: 'ses_child1', depth: 1, toolCallId: 'call_sub', agent: 'explore', description: 'Explore auth', status: 'running', startedAt: Date.now() - 65_000 };
const inner: Subagent = { id: 'ses_child2', parentId: 'ses_child1', depth: 2, toolCallId: 'call_inner', agent: 'general', description: 'Read the tests', model: 'anthropic/claude-haiku-5-5', status: 'completed', startedAt: 1, endedAt: 2 };

const card = (toolCallId: string, subagentId: string, status: 'running' | 'completed' = 'completed'): TranscriptItem => ({ kind: 'tool', id: 1, toolCallId, title: 'subagent', name: 'subagent', toolKind: 'think', status, subagentId });

function openSession(session: Partial<Session> = {}, { items = [card('call_sub', 'ses_child1')], subagents = [explore, inner], replies = {} }: { items?: TranscriptItem[]; subagents?: Subagent[]; replies?: ConstructorParameters<typeof FakeMain>[1] } = {}) {
  const shown = { ...base, ...session };
  const main = new FakeMain({ projects: [project], sessions: [shown] }, replies);
  render(
    <ApiProvider api={main}>
      <App />
    </ApiProvider>,
  );
  if (shown.status === 'working') fireEvent.click(screen.getByRole('button', { name: 'Working' }));
  openFromSidebar(shown.title);
  act(() => {
    main.publish('transcript', [{ kind: 'user', id: 0, text: 'Fix the login bug' }, ...items], { sessionId: 7 });
    main.publish('subagents', subagents, { sessionId: 7 });
  });
  const chat = () => screen.getByRole('log', { name: 'Conversation' });
  const subagentTranscript = (subagentId: string, list: TranscriptItem[]) => act(() => main.publish('subagentTranscript', list, { sessionId: 7, subagentId }));
  return { main, chat, subagentTranscript };
}

const breadcrumb = () => screen.getByRole('navigation', { name: 'Breadcrumb' });
const crumb = (name: string) => within(breadcrumb()).getByRole('button', { name });
const crumbs = () => within(breadcrumb()).getAllByRole('listitem').map((item) => item.textContent);
const trailState = () => breadcrumb().nextElementSibling!.textContent;
const shownLog = () => screen.getByRole('log').getAttribute('aria-label');
const escape = (target: Element = document.activeElement ?? document.body, init: KeyboardEventInit = {}) => fireEvent.keyDown(target, { key: 'Escape', ...init });
const deepest: Subagent = { id: 'ses_child3', parentId: 'ses_child2', depth: 3, toolCallId: 'call_deep', description: 'List the fixtures', status: 'completed', startedAt: 1000, endedAt: 13_000 };

const subagentCard = (name: RegExp) => screen.getByRole('button', { name });

describe('Subagents', () => {
  it("show as a card where the agent started them: the agent, what it does, how it goes, and a Stop while it runs", () => {
    const { main, chat } = openSession();

    const shown = within(chat()).getByRole('group', { name: 'Subagent: Explore auth' });
    expect(within(shown).getByText('explore')).toBeTruthy();
    expect(within(shown).getByText('Running')).toBeTruthy();
    expect(within(shown).getByText(/1m/)).toBeTruthy();
    expect(within(chat()).queryByText('subagent')).toBeNull();

    fireEvent.click(within(shown).getByRole('button', { name: 'Stop Subagent Explore auth' }));
    expect(main.invoked.filter((c) => c.command === 'sessions.stopSubagent')).toEqual([{ command: 'sessions.stopSubagent', params: { id: 7, subagentId: 'ses_child1' } }]);
  });

  it('show an ended one without Stop, and its model when it is not the Session\'s', () => {
    const { chat } = openSession({}, { items: [card('call_inner', 'ses_child2')], subagents: [explore, inner] });

    const shown = within(chat()).getByRole('group', { name: 'Subagent: Read the tests' });
    expect(within(shown).getByText('Completed')).toBeTruthy();
    expect(within(shown).getByText('anthropic/claude-haiku-5-5')).toBeTruthy();
    expect(within(shown).queryByRole('button', { name: /Stop/ })).toBeNull();
  });

  it("open readonly in place of the conversation, a footer with the model and Stop in place of the composer, nested ones within", () => {
    const { chat, subagentTranscript } = openSession();
    expect(screen.getByRole('textbox', { name: 'Prompt' })).toBeTruthy();

    fireEvent.click(subagentCard(/Open Subagent Explore auth/));
    subagentTranscript('ses_child1', [
      { kind: 'agent', id: 0, text: 'Looking in src/.', streaming: false },
      card('call_inner', 'ses_child2'),
    ]);
    const view = screen.getByRole('log', { name: 'Subagent Explore auth' });
    expect(within(view).getByText('Looking in src/.')).toBeTruthy();
    expect(screen.queryByRole('log', { name: 'Conversation' })).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Prompt' })).toBeNull();
    const footer = screen.getByRole('contentinfo', { name: 'Subagent' });
    expect(footer.textContent).toBe('opencode/pulse-freeStop');
    expect(within(footer).getAllByRole('button')).toEqual([within(footer).getByRole('button', { name: 'Stop Subagent Explore auth' })]);

    fireEvent.click(within(view).getByRole('button', { name: /Open Subagent Read the tests/ }));
    const saidAt = Date.UTC(2026, 10, 11, 9, 30);
    subagentTranscript('ses_child2', [{ kind: 'agent', id: 0, text: 'The tests cover it.', streaming: false, at: saidAt }]);
    const read = within(screen.getByRole('log', { name: 'Subagent Read the tests' }));
    expect(read.getByText('The tests cover it.')).toBeTruthy();
    expect(read.getByRole('time').getAttribute('dateTime')).toBe('2026-11-11T09:30:00.000Z');
    expect(read.getAllByRole('separator')).toHaveLength(1);
    const nested = screen.getByRole('contentinfo', { name: 'Subagent' });
    expect(nested.textContent).toBe('anthropic/claude-haiku-5-5');
    expect(within(nested).queryByRole('button')).toBeNull();

    fireEvent.click(crumb('explore · Explore auth'));
    expect(screen.getByRole('log', { name: 'Subagent Explore auth' })).toBeTruthy();
    fireEvent.click(crumb('Session'));
    expect(chat()).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Prompt' })).toBeTruthy();
  });

  it("open at their foot, and go back to the foot of the Session's conversation", () => {
    const { chat } = openSession();
    const scrolling = fakeScrolling();

    fireEvent.click(subagentCard(/Open Subagent Explore auth/));
    expect(scrolling.topOf(screen.getByRole('log', { name: 'Subagent Explore auth' }))).toBe(700);

    fireEvent.click(crumb('Session'));
    expect(scrolling.topOf(chat())).toBe(700);
  });

  it('show what their parent asked of them, first in their view, as the words of the parent and not the user', () => {
    const { subagentTranscript } = openSession({}, { subagents: [{ ...explore, prompt: 'Find where **sessions** are checked.' }] });

    fireEvent.click(subagentCard(/Open Subagent Explore auth/));
    subagentTranscript('ses_child1', [{ kind: 'agent', id: 0, text: 'Looking in src/.', streaming: false }]);

    const view = screen.getByRole('log', { name: 'Subagent Explore auth' });
    const prompt = within(view).getByRole('region', { name: 'Prompt from OpenCode' });
    expect(prompt.closest('.msg.user')).toBeNull();
    expect(view.textContent).toMatch(/^Prompt from OpenCodeFind where sessions are checked\..*Looking in src\/\./);
    expect(within(prompt).getByText('sessions').tagName).toBe('STRONG');
  });

  it('show the tokens they used once they ended', () => {
    const running = openSession({}, { subagents: [{ ...explore, tokens: 41_000 }] });
    expect(within(running.chat()).queryByText(/tokens/)).toBeNull();

    act(() => running.main.publish('subagents', [{ ...explore, status: 'completed', endedAt: Date.now(), tokens: 42_000 }], { sessionId: 7 }));
    expect(within(within(running.chat()).getByRole('group', { name: 'Subagent: Explore auth' })).getByText('42k tokens')).toBeTruthy();
  });

  it('add up their tokens in Usage, apart from the context', () => {
    const { main } = openSession({ context: { used: 50_000, size: 200_000 }, usage: { tokens: 240_000, reportedCost: 1, workingMs: 1000 } }, { subagents: [{ ...explore, tokens: 42_000 }, { ...inner, tokens: 18_000 }] });

    fireEvent.click(within(screen.getByRole('group', { name: 'Session at a glance' })).getByRole('button', { name: 'Context 25% used' }));
    const usage = screen.getByRole('dialog', { name: 'Usage' });
    expect(within(usage).getByRole('meter', { name: 'Context used' }).getAttribute('aria-valuenow')).toBe('25');
    expect(within(usage).getByText('240k tokens')).toBeTruthy();
    expect(within(usage).getByText('60k by Subagents · $1.00 so far · 1s working')).toBeTruthy();
    expect(within(usage).getAllByRole('meter')).toHaveLength(1);

    act(() => main.publish('subagents', [explore], { sessionId: 7 }));
    expect(within(usage).queryByText(/by Subagents/)).toBeNull();
  });

  it('fold the tool calls in a row in their view into one line, as the Session does, the one going on now ending it', () => {
    const { subagentTranscript } = openSession();

    fireEvent.click(subagentCard(/Open Subagent Explore auth/));
    subagentTranscript('ses_child1', [
      { kind: 'tool', id: 1, toolCallId: 'call_1', title: 'read', name: 'read', toolKind: 'read', subject: 'src/auth.ts', status: 'completed' },
      { kind: 'thinking', id: 2, text: 'Now the callers.', streaming: false },
      { kind: 'tool', id: 3, toolCallId: 'call_3', title: 'grep', name: 'grep', toolKind: 'search', subject: 'checkSession', status: 'running' },
    ]);

    const view = screen.getByRole('log', { name: 'Subagent Explore auth' });
    const run = within(view).getByRole('button', { name: /2 calls/ });
    expect(run.textContent).toContain('Read 1 file, searched once · grep checkSession');
    expect(within(run).getByRole('img', { name: 'Running' })).toBeTruthy();
    expect(within(view).queryByText('Now the callers.')).toBeNull();
  });

  it('list in a Glance strip chip, at every depth, a click opening one', () => {
    const { subagentTranscript } = openSession({ runningSubagents: 1 });
    const glance = screen.getByRole('group', { name: 'Session at a glance' });

    const chip = within(glance).getByRole('button', { name: '2 Subagents, 1 running' });
    expect(chip.querySelector('.spin')).toBeNull();

    fireEvent.click(chip);
    const list = screen.getByRole('dialog', { name: 'Subagents' });
    const rows = within(list).getAllByRole('button');
    expect(rows.map((row) => row.textContent)).toEqual(['exploreExplore authRunning', 'generalRead the testsCompleted']);
    expect(rows[1]!.closest('li')?.style.paddingLeft).not.toBe(rows[0]!.closest('li')?.style.paddingLeft);
    expect(within(list).queryByRole('button', { name: /Stop/ })).toBeNull();

    fireEvent.click(rows[1]!);
    subagentTranscript('ses_child2', []);
    expect(screen.getByRole('log', { name: 'Subagent Read the tests' })).toBeTruthy();
  });

  it('keep the chip, still, once they have all ended, so what they did stays at hand', () => {
    openSession({ status: 'waiting', waitingReason: 'finished' }, { subagents: [{ ...explore, status: 'completed', endedAt: 3 }, inner] });
    const chip = within(screen.getByRole('group', { name: 'Session at a glance' })).getByRole('button', { name: '2 Subagents' });
    expect(chip.querySelector('.spin')).toBeNull();

    fireEvent.click(chip);
    expect(within(screen.getByRole('dialog', { name: 'Subagents' })).getAllByRole('button')).toHaveLength(2);
  });

  it('show no chip before any is started', () => {
    openSession({ status: 'waiting', waitingReason: 'finished' }, { items: [], subagents: [] });
    expect(within(screen.getByRole('group', { name: 'Session at a glance' })).queryByRole('button', { name: /Subagent/ })).toBeNull();
  });

  it("leave the Session's Stop to its agent's run: while only Subagents work, there is none, and a message goes now", () => {
    openSession({ runningSubagents: 1, backgroundOnly: true });

    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Prompt' }).getAttribute('aria-placeholder')).toMatch(/^Reply to OpenCode…/);
  });

  it("name the Subagent an Approval request comes from, and point to it from the Subagent's view", () => {
    const approval: TranscriptItem = { kind: 'approval', id: 2, title: '/home/elsewhere/a.txt', tool: 'write', detail: '/home/elsewhere/a.txt', state: 'asked', subagent: { id: 'ses_child1', description: 'Explore auth' } };
    const { chat, subagentTranscript } = openSession({ status: 'waiting', waitingReason: 'approval', runningSubagents: 1 }, { items: [card('call_sub', 'ses_child1'), approval] });

    expect(within(chat()).getByText('From Subagent Explore auth')).toBeTruthy();

    fireEvent.click(subagentCard(/Open Subagent Explore auth/));
    subagentTranscript('ses_child1', []);
    const view = screen.getByRole('log', { name: 'Subagent Explore auth' });
    fireEvent.click(within(view).getByRole('button', { name: 'Answer it in the Session' }));
    expect(chat()).toBeTruthy();
  });

  it('show the Background commands left running in a chip, and a Stop that ends them while only they run', () => {
    const { main } = openSession({ backgroundOnly: true, backgroundCommands: 2 }, { items: [], subagents: [] });

    expect(within(screen.getByRole('group', { name: 'Session at a glance' })).getByText('2 Background commands')).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Prompt' }).getAttribute('aria-placeholder')).toMatch(/^Reply to OpenCode…/);
    fireEvent.click(screen.getByRole('button', { name: 'Stop the Background commands' }));
    expect(main.invoked).toContainEqual({ command: 'sessions.stop', params: { id: 7 } });
  });

  it('offer no Stop for Background commands while a Subagent works too', () => {
    openSession({ backgroundOnly: true, backgroundCommands: 1, runningSubagents: 1 });

    expect(within(screen.getByRole('group', { name: 'Session at a glance' })).getByText('1 Background command')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Stop the Background commands' })).toBeNull();
  });
});

describe("the Subagent view's breadcrumb", () => {
  function openDeepest() {
    const opened = openSession({ runningSubagents: 1 }, { subagents: [explore, inner, deepest] });
    fireEvent.click(screen.getByRole('button', { name: '3 Subagents, 1 running' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Subagents' })).getByRole('button', { name: /List the fixtures/ }));
    return opened;
  }

  it('takes the place of the Glance strip, naming every level from the Session down', () => {
    openDeepest();

    expect(screen.queryByRole('group', { name: 'Session at a glance' })).toBeNull();
    expect(crumbs()).toEqual(['Session', 'explore · Explore auth', 'general · Read the tests', 'List the fixtures']);
    expect(within(breadcrumb()).getAllByRole('button')).toHaveLength(3);
    expect(breadcrumb().querySelector('[aria-current="page"]')?.textContent).toBe('List the fixtures');
    expect(trailState()).toBe('Completed12s');

    fireEvent.click(crumb('explore · Explore auth'));
    expect(shownLog()).toBe('Subagent Explore auth');
    expect(crumbs()).toEqual(['Session', 'explore · Explore auth']);

    fireEvent.click(crumb('Session'));
    expect(shownLog()).toBe('Conversation');
    expect(screen.getByRole('group', { name: 'Session at a glance' })).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Breadcrumb' })).toBeNull();
  });

  it.each([
    ['completed', 'Completed1m'],
    ['failed', 'Failed1m'],
    ['interrupted', 'Stopped1m'],
  ] as const)('follows a Subagent that ends as %s while shown, its Stop going', (status, state) => {
    const { main } = openSession();
    fireEvent.click(subagentCard(/Open Subagent Explore auth/));
    expect(trailState()).toMatch(/^Running1m \d+s$/);
    screen.getByRole('button', { name: 'Stop Subagent Explore auth' }).focus();

    act(() => main.publish('subagents', [{ ...explore, status, endedAt: explore.startedAt + 60_000 }, inner], { sessionId: 7 }));
    expect(trailState()).toBe(state);
    expect(shownLog()).toBe('Subagent Explore auth');
    expect(screen.queryByRole('button', { name: /^Stop Subagent/ })).toBeNull();
    escape();
    expect(shownLog()).toBe('Conversation');
  });

  it.each([
    ['Needs approval', { kind: 'approval', id: 2, title: 'a.txt', tool: 'write', detail: 'a.txt', state: 'asked', subagent: { id: 'ses_child1', description: 'Explore auth' } }],
    ['Asked a question', { kind: 'question', id: 2, message: 'Which one?', fields: [], state: 'asked', subagent: { id: 'ses_child1', description: 'Explore auth' } }],
  ] as [string, TranscriptItem][])('says %s while the Subagent waits on the user', (state, item) => {
    openSession({ status: 'waiting', waitingReason: 'approval', runningSubagents: 1 }, { items: [card('call_sub', 'ses_child1'), item] });
    fireEvent.click(subagentCard(/Open Subagent Explore auth/));
    expect(trailState()).toBe(state);
  });

  it('goes up one level on each Escape, then leaves Escape to the Session', () => {
    openDeepest();

    escape();
    expect(shownLog()).toBe('Subagent Read the tests');
    escape(undefined, { repeat: true });
    expect(shownLog()).toBe('Subagent Read the tests');
    escape();
    expect(shownLog()).toBe('Subagent Explore auth');
    escape();
    expect(shownLog()).toBe('Conversation');
    expect(escape()).toBe(true);
    expect(shownLog()).toBe('Conversation');
  });

  it('leaves Escape to an open menu, then takes the next one', () => {
    openDeepest();
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));

    escape();
    expect(screen.queryByRole('menu')).toBeNull();
    expect(shownLog()).toBe('Subagent List the fixtures');
    escape();
    expect(shownLog()).toBe('Subagent Read the tests');
  });

  it('leaves Escape to a dialog and to a field being typed in', () => {
    openDeepest();
    const dialog = document.body.appendChild(document.createElement('div'));
    dialog.setAttribute('aria-modal', 'true');
    escape(document.body);
    expect(shownLog()).toBe('Subagent List the fixtures');
    dialog.remove();

    const field = document.body.appendChild(document.createElement('input'));
    escape(field);
    expect(shownLog()).toBe('Subagent List the fixtures');
    field.remove();
  });

  it('hands the focus to the Subagent shown, then back to the composer in the Session', () => {
    openSession();
    const open = subagentCard(/Open Subagent Explore auth/);
    open.focus();
    fireEvent.click(open);
    expect(document.activeElement).toBe(screen.getByRole('log', { name: 'Subagent Explore auth' }));

    crumb('Session').focus();
    fireEvent.click(crumb('Session'));
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Prompt' }));
  });

  it('leaves Escape to the Archive dialog, which takes it for itself', async () => {
    openSession({ status: 'waiting', waitingReason: 'finished' }, { replies: { 'sessions.archive': () => ({ archived: false, unsavedWork: { uncommitted: true, unpushedCommits: 0, detached: false } }) } });
    fireEvent.click(subagentCard(/Open Subagent Explore auth/));
    fireEvent.keyDown(document.body, { key: 'e' });
    const dialog = await screen.findByRole('alertdialog', { name: 'Archive with unsaved work?' });

    expect(escape(dialog)).toBe(false);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(shownLog()).toBe('Subagent Explore auth');
  });

  it('leaves Escape to a terminal', () => {
    openDeepest();
    const terminal = document.body.appendChild(document.createElement('div'));
    terminal.className = 'terminal-screen';
    escape(terminal);
    expect(shownLog()).toBe('Subagent List the fixtures');
    terminal.remove();
  });

  it('leads to the Session from a Subagent whose parent is unknown', () => {
    openSession({}, { items: [card('call_inner', 'ses_child2')], subagents: [inner] });
    fireEvent.click(subagentCard(/Open Subagent Read the tests/));
    expect(crumbs()).toEqual(['Session', 'general · Read the tests']);
    escape();
    expect(shownLog()).toBe('Conversation');
  });

  it("closes the Glance strip's Popover on the way in, so it stays closed on the way back", () => {
    openSession({ context: { used: 50_000, size: 200_000 } });
    fireEvent.click(screen.getByRole('button', { name: 'Context 25% used' }));
    fireEvent.click(subagentCard(/Open Subagent Explore auth/));
    fireEvent.click(crumb('Session'));
    expect(screen.queryByRole('dialog', { name: 'Usage' })).toBeNull();
  });

  it('leaves Escape to Review mode, entered after the Subagent was opened', () => {
    openDeepest();
    fireEvent.keyDown(document.body, { key: 'D', ctrlKey: true, shiftKey: true });
    expect(screen.getByRole('region', { name: 'Review mode' })).toBeTruthy();

    escape(document.body);
    expect(screen.queryByRole('region', { name: 'Review mode' })).toBeNull();
    expect(shownLog()).toBe('Subagent List the fixtures');
    escape(document.body);
    expect(shownLog()).toBe('Subagent Read the tests');
  });

  it('leaves Escape to the Side area while it is a drawer over the Subagent', () => {
    openDeepest();
    act(() => {
      window.innerWidth = 720;
      window.dispatchEvent(new Event('resize'));
    });
    fireEvent.click(screen.getByRole('button', { name: 'Show the Side area' }));
    expect(document.querySelector('.drawer-scrim')).toBeTruthy();

    escape();
    expect(document.querySelector('.drawer-scrim')).toBeNull();
    expect(shownLog()).toBe('Subagent List the fixtures');
    escape();
    expect(shownLog()).toBe('Subagent Read the tests');
  });

  it("is gone once another Session opens, and coming back shows the Session's conversation", () => {
    const { main } = openDeepest();
    act(() => main.publish('sessions', [{ ...base, runningSubagents: 1 }, { ...base, id: 8, title: 'Other work' }]));
    openFromSidebar('Other work');
    expect(screen.queryByRole('navigation', { name: 'Breadcrumb' })).toBeNull();
    expect(shownLog()).toBe('Conversation');

    openFromSidebar('Fix the login bug');
    expect(screen.queryByRole('navigation', { name: 'Breadcrumb' })).toBeNull();
    expect(shownLog()).toBe('Conversation');
  });
});
