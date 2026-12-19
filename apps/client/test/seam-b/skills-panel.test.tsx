import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import type { AgentCommand, Project, Session, Subagent, TranscriptItem } from '../../src/shared/api';
import { FakeMain } from './fake-main';
import { recordScrollsIntoView } from './scrolling';
import { openFromSidebar } from './sidebar';

afterEach(cleanup);

const project: Project = {
  id: 1,
  name: 'billing-api',
  color: 'blue',
  defaultAgent: 'Claude Code',
  branchPrefix: 'loom',
  checkout: { environmentId: 'native', path: '/home/dev/billing-api' },
  forge: { state: 'available', checking: false, kind: 'github', repository: 'acme/billing-api' },
};
const session: Session = {
  id: 7,
  projectId: 1,
  title: 'Fix login',
  workingCopy: { kind: 'worktree', path: '/home/dev/loom/worktrees/billing-api/fix-login' },
  branch: 'loom/fix-login',
  agent: 'Claude Code',
  status: 'waiting',
  waitingReason: 'finished',
  unread: false,
  createdAt: 1,
  updatedAt: 1,
};
const commands: AgentCommand[] = [
  { kind: 'skill', name: 'code-review', description: 'Review the branch.' },
  { kind: 'skill', name: 'tdd', description: 'Test-driven development.' },
  { kind: 'command', name: 'compact' },
];
const skillCall = (id: number, skill: string): TranscriptItem => ({ kind: 'tool', id, toolCallId: `toolu_${id}`, title: `Load skill: ${skill}`, name: 'Skill', input: JSON.stringify({ skill }), status: 'completed' });
const explore: Subagent = { id: 'sub_1', depth: 1, toolCallId: 'toolu_task', description: 'Explore auth', status: 'completed', startedAt: 1, endedAt: 2 };

function openSkills(items: TranscriptItem[], { subagents = [], skillText = 'A skill.' }: { subagents?: Subagent[]; skillText?: string } = {}) {
  const main = new FakeMain({ projects: [project], sessions: [session] }, { 'projects.commands': () => commands, 'sessions.skill': () => ({ text: skillText }) });
  render(
    <ApiProvider api={main}>
      <App />
    </ApiProvider>,
  );
  openFromSidebar(session.title);
  act(() => {
    main.publish('transcript', items, { sessionId: session.id });
    main.publish('subagents', subagents, { sessionId: session.id });
  });
  const side = () => screen.getByRole('complementary', { name: 'Side area' });
  fireEvent.click(within(side()).getByRole('button', { name: 'Add a Panel to the Side area' }));
  fireEvent.click(within(screen.getByRole('menu', { name: 'Add a Panel to the Side area' })).getByRole('menuitem', { name: 'Skills' }));
  return { main, panel: () => within(side()).getByRole('tabpanel') };
}

const entries = (panel: HTMLElement) => within(within(panel).getByRole('list', { name: 'Skills used' })).queryAllByRole('button').map((b) => b.getAttribute('aria-label'));

describe('the Skills panel', () => {
  it('says so when the Session used no skill', async () => {
    const { panel } = openSkills([{ kind: 'user', id: 1, text: '/compact please', at: 1 }]);
    expect(await within(panel()).findByText(/No skills used yet/)).toBeTruthy();
  });

  it('lists a skill you sent and the skills the agent loaded, once each with a count, newest first', async () => {
    const { panel } = openSkills([
      { kind: 'user', id: 1, text: '/code-review the branch', at: 1_000 },
      { kind: 'agent', id: 2, text: 'Reviewing.', streaming: false, at: 2_000 },
      skillCall(3, 'tdd'),
      { kind: 'user', id: 4, text: 'Again', at: 3_000 },
      skillCall(5, 'tdd'),
    ]);
    await within(panel()).findByRole('list', { name: 'Skills used' });
    expect(entries(panel())).toEqual(['tdd, by agent, 2 times', 'code-review, by you, 1 time']);
  });

  it("marks a skill a Subagent loaded as the Subagent's", async () => {
    const { main, panel } = openSkills([{ kind: 'user', id: 1, text: 'Go', at: 1 }, { kind: 'tool', id: 2, toolCallId: 'toolu_task', title: 'Task', name: 'Task', status: 'completed', subagentId: 'sub_1' }], { subagents: [explore] });
    act(() => main.publish('subagentTranscript', [skillCall(0, 'tdd')], { sessionId: session.id, subagentId: 'sub_1' }));
    expect(await within(panel()).findByRole('button', { name: 'tdd, by a Subagent, 1 time' })).toBeTruthy();
  });

  it("unfolds to the skill's text and each use, and Show takes the conversation to that use's turn", async () => {
    const scrolled = recordScrollsIntoView();
    const { panel } = openSkills(
      [
        { kind: 'user', id: 1, text: 'Start', at: 1_000 },
        skillCall(2, 'tdd'),
        { kind: 'user', id: 3, text: 'Then the rest', at: 2_000 },
        { kind: 'agent', id: 4, text: 'Loading it again.', streaming: false, at: 3_000 },
        skillCall(5, 'tdd'),
        { kind: 'user', id: 6, text: 'Thanks', at: 4_000 },
      ],
      { skillText: '# Test-Driven Development\n\nRed before green.' },
    );
    const row = await within(panel()).findByRole('button', { name: 'tdd, by agent, 2 times' });
    expect(within(row).getByText('Test-driven development.')).toBeTruthy();
    expect(row.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(row);
    expect(row.getAttribute('aria-expanded')).toBe('true');
    expect(await within(panel()).findByText('Red before green.')).toBeTruthy();
    const uses = within(panel()).getByRole('list', { name: 'Uses of tdd' });
    const shows = within(uses).getAllByRole('button', { name: /^Show in the conversation/ });
    expect(shows).toHaveLength(2);

    fireEvent.click(shows[0]!);
    expect(scrolled.at(-1)?.textContent).toContain('Start');
    fireEvent.click(shows[1]!);
    expect(scrolled.at(-1)?.textContent).toContain('Then the rest');
  });

  it('filters by who used the skills, once more than one did', async () => {
    const { panel } = openSkills([{ kind: 'user', id: 1, text: '/code-review the branch', at: 1_000 }, skillCall(2, 'tdd')]);
    const filter = await within(panel()).findByRole('group', { name: 'Show skills used by' });
    expect(within(filter).getAllByRole('button').map((b) => b.textContent)).toEqual(['All', 'You', 'Agent']);

    fireEvent.click(within(filter).getByRole('button', { name: 'You' }));
    expect(entries(panel())).toEqual(['code-review, by you, 1 time']);
    fireEvent.click(within(filter).getByRole('button', { name: 'All' }));
    expect(entries(panel())).toEqual(['tdd, by agent, 1 time', 'code-review, by you, 1 time']);
  });

  it('offers no filter when one kind of user used every skill', async () => {
    const { panel } = openSkills([{ kind: 'user', id: 1, text: 'Go', at: 1 }, skillCall(2, 'tdd')]);
    await within(panel()).findByRole('list', { name: 'Skills used' });
    expect(within(panel()).queryByRole('group', { name: 'Show skills used by' })).toBeNull();
  });
});
