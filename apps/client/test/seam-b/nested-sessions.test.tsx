import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import { type ApprovalItem, type Ask, type Project, type QuestionItem, type Session, type TranscriptItem } from '../../src/shared/api';
import { DEFAULT_SETTINGS } from '../../src/shared/settings';
import { DELEGATION_INSTRUCTIONS_MAX } from '../../src/shared/nested-sessions';
import { startNewSession } from './new-session';
import { FakeMain } from './fake-main';
import { settingsPage } from './settings-page';
import { openFromSidebar } from './sidebar';
import { typeIn } from './prompt';

afterEach(cleanup);

function renderApp(main: FakeMain) {
  render(
    <ApiProvider api={main}>
      <App />
    </ApiProvider>,
  );
  return main;
}

const project: Project = {
  id: 1,
  name: 'billing-api',
  color: 'blue',
  defaultAgent: 'OpenCode',
  branchPrefix: 'loom',
  checkout: { environmentId: 'native', path: '/home/dev/billing-api' },
  forge: { state: 'available', checking: false, kind: 'github', repository: 'acme/billing-api' },
};

const root: Session = {
  id: 7,
  projectId: 1,
  title: 'Checkout redesign',
  workingCopy: { kind: 'worktree', path: '/home/dev/loom/worktrees/billing-api/checkout-redesign' },
  branch: 'loom/checkout-redesign',
  agent: 'OpenCode',
  status: 'waiting',
  waitingReason: 'finished',
  unread: false,
  createdAt: 1,
  updatedAt: 1,
};

function openSession(session: Session) {
  openFromSidebar(session.title);
  return screen.getByRole('region', { name: 'Session header' });
}

describe('Settings: Experimental', () => {
  it('has Nested sessions off until ticked, with no running limit to set', async () => {
    const main = renderApp(new FakeMain());
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    settingsPage('Experimental');
    const box = screen.getByRole('checkbox', { name: 'Nested sessions' }) as HTMLInputElement;
    expect(box.checked).toBe(false);

    fireEvent.click(box);

    expect(main.calls('settings.set')).toEqual([{ nestedSessions: true }]);
    await screen.findByRole('textbox', { name: 'Delegation instructions' });
    expect(screen.queryByText(/runs at once/)).toBeNull();
  });

  it('offers the default Delegation instructions only while Nested sessions are on, and saves them', async () => {
    const main = renderApp(new FakeMain());
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    settingsPage('Experimental');
    expect(screen.queryByRole('textbox', { name: 'Delegation instructions' })).toBeNull();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Nested sessions' }));
    const field = await screen.findByRole('textbox', { name: 'Delegation instructions' });
    fireEvent.change(field, { target: { value: 'Write the spec first, then the tasks.' } });
    fireEvent.blur(field);

    await waitFor(() => expect(main.calls('settings.set')).toEqual([{ nestedSessions: true }, { delegationInstructions: 'Write the spec first, then the tasks.' }]));
  });

  it('refuses default Delegation instructions past their longest, unsent', () => {
    const main = renderApp(new FakeMain({ settings: { ...DEFAULT_SETTINGS, nestedSessions: true } }));
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    settingsPage('Experimental');
    const field = screen.getByRole('textbox', { name: 'Delegation instructions' });

    fireEvent.change(field, { target: { value: 'x'.repeat(DELEGATION_INSTRUCTIONS_MAX + 1) } });
    fireEvent.blur(field);

    expect(screen.getByRole('alert').textContent).toContain(`at most ${DELEGATION_INSTRUCTIONS_MAX.toLocaleString('en')} characters`);
    expect(main.calls('settings.set')).toEqual([]);
  });
});

describe("a Project's Delegation instructions", () => {
  function openProject(main: FakeMain) {
    renderApp(main);
    fireEvent.click(screen.getByRole('button', { name: 'Projects' }));
    return screen.getByRole('dialog', { name: 'Projects' });
  }

  it('are offered only while Nested sessions are on', () => {
    const page = openProject(new FakeMain({ projects: [project] }));

    expect(within(page).queryByRole('textbox', { name: 'Delegation instructions' })).toBeNull();
  });

  it("fall back to the default in Settings, shown until the Project has its own, and go back to it when emptied", async () => {
    const main = new FakeMain({ projects: [project], settings: { ...DEFAULT_SETTINGS, nestedSessions: true, delegationInstructions: 'Write the spec first.' } });
    const field = within(openProject(main)).getByRole('textbox', { name: 'Delegation instructions' }) as HTMLTextAreaElement;
    expect(field.value).toBe('');
    expect(field.placeholder).toBe('Write the spec first.');

    fireEvent.change(field, { target: { value: 'Review each Merge request before telling me.' } });
    fireEvent.blur(field);
    await waitFor(() => expect(main.calls('projects.edit')).toEqual([{ id: 1, delegationInstructions: 'Review each Merge request before telling me.' }]));

    fireEvent.change(field, { target: { value: ' ' } });
    fireEvent.blur(field);
    await waitFor(() => expect(main.calls('projects.edit')).toContainEqual({ id: 1, delegationInstructions: null }));
  });
});

describe('one kind of Session', () => {
  const plain: Session = { ...root, id: 8, title: 'Fix the login bug' };
  const on = { ...DEFAULT_SETTINGS, nestedSessions: true };

  it('starts a plain Session from the New Session dialog, with no Lead switch', async () => {
    const main = renderApp(new FakeMain({ projects: [project], settings: on }, { 'sessions.start': () => root }));
    const pane = startNewSession();
    expect(within(pane).queryByRole('switch', { name: 'Lead' })).toBeNull();

    fireEvent.click(within(pane).getByRole('radio', { name: 'Checkout' }));
    typeIn(within(pane).getByRole('textbox', { name: 'Prompt' }), 'Follow the billing issues');
    fireEvent.click(within(pane).getByRole('button', { name: 'Send' }));

    await waitFor(() => expect(main.calls('sessions.start')).toEqual([{ projectId: 1, workingCopy: 'checkout', agent: 'OpenCode', approvalMode: 'supervised', prompt: 'Follow the billing issues' }]));
  });

  it('shows no Lead badge in the header, and offers no Make Lead action', () => {
    renderApp(new FakeMain({ projects: [project], sessions: [root, plain], settings: on }));

    expect(within(openSession(root)).queryByText('Lead')).toBeNull();
    fireEvent.contextMenu(openSession(plain));
    expect(within(screen.getByRole('menu')).getAllByRole('menuitem').map((item) => item.textContent)).not.toContain('Make Lead…');
  });
});

describe('a Nested session a Session started', () => {
  const task = (id: number, title: string): Session => ({ ...root, id, title, parentId: root.id, status: 'working', waitingReason: undefined, createdAt: id });
  const toast = () => within(screen.getByRole('group', { name: 'What was done' }));

  it('is told in a toast, Open showing it', () => {
    const main = renderApp(new FakeMain({ projects: [project], sessions: [root, task(8, 'Spec the checkout steps')], settings: DEFAULT_SETTINGS }));
    expect(screen.queryByRole('group', { name: 'What was done' })).toBeNull();

    act(() => main.publish('sessions', [root, task(8, 'Spec the checkout steps'), task(9, 'Checkout spec')]));

    expect(toast().getByText('“Checkout redesign” started “Checkout spec”.')).toBeTruthy();
    fireEvent.click(toast().getByRole('button', { name: 'Open' }));
    expect(within(screen.getByRole('region', { name: 'Session header' })).getByText('Checkout spec')).toBeTruthy();
  });

  it('counts them when a Session started several at once', () => {
    const main = renderApp(new FakeMain({ projects: [project], sessions: [root], settings: DEFAULT_SETTINGS }));

    act(() => main.publish('sessions', [root, task(8, 'Cart'), task(9, 'Payment')]));

    expect(toast().getByText('“Checkout redesign” started 2 Nested sessions.')).toBeTruthy();
    expect(toast().queryByRole('button', { name: 'Open' })).toBeNull();
  });
});

describe('a Nested session its parent messaged, stopped or archived', () => {
  const cart: Session = { ...root, id: 8, title: 'Cart', parentId: root.id, status: 'waiting', waitingReason: 'stopped' };
  const toast = () => within(screen.getByRole('group', { name: 'What was done' }));

  it('is told in a toast, Open showing it', () => {
    const main = renderApp(new FakeMain({ projects: [project], sessions: [root, cart], settings: DEFAULT_SETTINGS }));

    act(() => main.publish('nestedSessionAction', { kind: 'stopped', parentId: root.id, sessionId: cart.id }));

    expect(toast().getByText('“Checkout redesign” stopped “Cart”.')).toBeTruthy();
    fireEvent.click(toast().getByRole('button', { name: 'Open' }));
    expect(within(screen.getByRole('region', { name: 'Session header' })).getByText('Cart')).toBeTruthy();
  });

  it('says when it sent one a message', () => {
    const main = renderApp(new FakeMain({ projects: [project], sessions: [root, cart], settings: DEFAULT_SETTINGS }));

    act(() => main.publish('nestedSessionAction', { kind: 'messaged', parentId: root.id, sessionId: cart.id }));

    expect(toast().getByText('“Checkout redesign” sent a message to “Cart”.')).toBeTruthy();
  });

  it('says when it archived one', () => {
    const main = renderApp(new FakeMain({ projects: [project], sessions: [root, { ...cart, status: 'archived' }], settings: DEFAULT_SETTINGS }));

    act(() => main.publish('nestedSessionAction', { kind: 'archived', parentId: root.id, sessionId: cart.id }));

    expect(toast().getByText('“Checkout redesign” archived “Cart”.')).toBeTruthy();
  });
});

describe('Nested session notifications in the Parent session’s conversation', () => {
  const cart: Session = { ...root, id: 8, title: 'Cart', parentId: root.id };

  it('show only as a label on the turn they started, a line per Session naming what happened, its name opening it', () => {
    const main = renderApp(new FakeMain({ projects: [project], sessions: [root, cart], settings: DEFAULT_SETTINGS }));
    openSession(root);
    const notifications = [
      { sessionId: 8, title: 'Cart', kind: 'finished' as const },
      { sessionId: 9, title: 'Payment', kind: 'question' as const, detail: 'Which currency?' },
      { sessionId: 8, title: 'Cart', kind: 'message' as const, detail: 'Use euros.' },
    ];
    act(() => main.publish('transcript', [{ kind: 'user', id: 0, text: 'Redesign the checkout' }, { kind: 'user', id: 1, text: '', notifications, report: { attention: 'needs', note: 'Payment asks.' } }, { kind: 'agent', id: 2, text: 'The cart is done.', streaming: false }], { sessionId: root.id }));

    const conversation = within(screen.getByRole('main', { name: 'Session' }));
    expect(conversation.getAllByText(/^(finished|asked a question|got a message from you)$/).map((line) => line.parentElement!.textContent)).toEqual(['Cartfinished', 'Paymentasked a question', 'Cartgot a message from you']);
    expect(conversation.queryByText('Which currency?')).toBeNull();
    expect(conversation.queryByText(/Nested session notification/)).toBeNull();
    fireEvent.click(conversation.getAllByRole('button', { name: 'Cart' })[0]!);
    expect(within(screen.getByRole('region', { name: 'Session header' })).getByText('Cart')).toBeTruthy();
  });

  it('say when a Session had its Merge request merged or closed, or was archived', () => {
    const main = renderApp(new FakeMain({ projects: [project], sessions: [root, cart], settings: DEFAULT_SETTINGS }));
    openSession(root);
    const notifications = [
      { sessionId: 8, title: 'Cart', kind: 'merged' as const, number: 12, archive: 'done' as const },
      { sessionId: 9, title: 'Payment', kind: 'closed' as const, number: 13, archive: 'done' as const },
      { sessionId: 10, title: 'Totals', kind: 'archived' as const, by: 'user' as const },
    ];
    act(() => main.publish('transcript', [{ kind: 'user', id: 0, text: 'Redesign the checkout' }, { kind: 'user', id: 1, text: '', notifications, report: { attention: 'needs', note: 'Pick what is next.' } }], { sessionId: root.id }));

    const conversation = within(screen.getByRole('main', { name: 'Session' }));
    expect(conversation.getAllByText(/^(had its Merge request (merged|closed without merging)|was archived)$/).map((line) => line.parentElement!.textContent)).toEqual(['Carthad its Merge request merged', 'Paymenthad its Merge request closed without merging', 'Totalswas archived']);
  });

  it('sit above the message the user sent with them', () => {
    const main = renderApp(new FakeMain({ projects: [project], sessions: [root, cart], settings: DEFAULT_SETTINGS }));
    openSession(root);
    act(() => main.publish('transcript', [{ kind: 'user', id: 0, text: 'Then the payment step.', notifications: [{ sessionId: 8, title: 'Cart', kind: 'failed', detail: 'Model overloaded' }] }], { sessionId: root.id }));

    const conversation = within(screen.getByRole('main', { name: 'Session' }));
    expect(conversation.getByText('failed').parentElement!.textContent).toBe('Cartfailed');
    expect(conversation.getByText('Then the payment step.')).toBeTruthy();
  });

  it('say when they paused, and how to resume them', () => {
    const main = renderApp(new FakeMain({ projects: [project], sessions: [root], settings: DEFAULT_SETTINGS }));
    openSession(root);
    act(() => main.publish('transcript', [{ kind: 'user', id: 0, text: 'Redesign the checkout' }, { kind: 'notifications-paused', id: 1, turns: 10 }], { sessionId: root.id }));

    expect(screen.getByRole('note').textContent).toBe('Nested session notifications paused after 10 turns in a row without a message from you. Your next message resumes them.');
  });
});

describe("a Nested session's conversation", () => {
  const cart: Session = { ...root, id: 8, title: 'Cart', parentId: root.id };

  it("labels the messages its Parent session sent with the Parent session's name, which opens it, and leaves the user's unlabelled", () => {
    const main = renderApp(new FakeMain({ projects: [project], sessions: [root, cart], settings: DEFAULT_SETTINGS }));
    openSession(cart);
    act(() =>
      main.publish(
        'transcript',
        [
          { kind: 'user', id: 0, text: 'Write the cart', byParent: true },
          { kind: 'agent', id: 1, text: 'Cart written.', streaming: false },
          { kind: 'user', id: 2, text: 'Use euros.' },
        ],
        { sessionId: cart.id },
      ),
    );

    const conversation = within(screen.getByRole('main', { name: 'Session' }));
    expect(conversation.getAllByText('sent this message').map((line) => line.parentElement!.textContent)).toEqual(['Checkout redesignsent this message']);
    expect(conversation.getByText('Write the cart').closest('[data-item-id]')!.textContent).toContain('Checkout redesignsent this message');
    expect(conversation.getByText('Use euros.').closest('[data-item-id]')!.textContent).not.toContain('sent this message');
    fireEvent.click(conversation.getByRole('button', { name: 'Checkout redesign' }));
    expect(within(screen.getByRole('region', { name: 'Session header' })).getByText('Checkout redesign')).toBeTruthy();
  });
});

describe("a Parent session's conversation between the user's messages", () => {
  const cart: Session = { ...root, id: 8, title: 'Cart', parentId: root.id };
  const payment: Session = { ...root, id: 9, title: 'Payment', parentId: root.id };
  const finished = (session: Session) => [{ sessionId: session.id, title: session.title, kind: 'finished' as const }];
  const conversation = () => within(screen.getByRole('log', { name: 'Conversation' }));
  const filter = (name: RegExp) => screen.getByRole('button', { name });

  function showParent(items: TranscriptItem[]) {
    const main = renderApp(new FakeMain({ projects: [project], sessions: [root, cart, payment], settings: DEFAULT_SETTINGS }));
    openSession(root);
    act(() => main.publish('transcript', items, { sessionId: root.id }));
    return main;
  }

  const started: TranscriptItem[] = [
    { kind: 'user', id: 0, text: 'Redesign the checkout' },
    { kind: 'agent', id: 1, text: 'I started the cart and the payment step.', streaming: false },
  ];

  it('folds the turns Nested session notifications started into a quiet log of their notes, each turn in full one click away', () => {
    showParent([
      ...started,
      { kind: 'user', id: 2, text: '', notifications: finished(cart), report: { attention: 'update', note: 'Cart done; totals next.' } },
      { kind: 'agent', id: 3, text: 'The cart is written and its tests pass.', streaming: false },
      { kind: 'user', id: 4, text: '', notifications: [{ sessionId: 9, title: 'Payment', kind: 'babysit', detail: 'failed checks' }], report: { attention: 'none', note: 'Sent back to fix lint.' } },
      { kind: 'agent', id: 5, text: 'The payment step failed lint; I asked it to fix it.', streaming: false },
    ]);

    expect(conversation().getByText('I started the cart and the payment step.')).toBeTruthy();
    expect(conversation().queryByText('The cart is written and its tests pass.')).toBeNull();
    const log = conversation().getByRole('button', { name: /2 updates/ });
    expect(log.textContent).toContain('Sent back to fix lint.');

    fireEvent.click(log);
    expect(conversation().getByText('Cart done; totals next.')).toBeTruthy();
    expect(conversation().getByText('The cart is written and its tests pass.')).toBeTruthy();
    expect(conversation().getByText('The payment step failed lint; I asked it to fix it.')).toBeTruthy();
  });

  it("shows a turn that needs the user in full and marked, counted until the user writes, as is one with a failed Session's news", () => {
    const items: TranscriptItem[] = [
      ...started,
      { kind: 'user', id: 2, text: '', notifications: finished(cart), report: { attention: 'needs', note: 'Pick the cart API.' } },
      { kind: 'agent', id: 3, text: 'Which cart API should it keep?', streaming: false },
      { kind: 'user', id: 4, text: '', notifications: [{ sessionId: 9, title: 'Payment', kind: 'failed', detail: 'Model overloaded' }] },
      { kind: 'agent', id: 5, text: 'The payment step failed: the model was overloaded.', streaming: false },
    ];
    const main = showParent(items);

    expect(conversation().getByText('Which cart API should it keep?')).toBeTruthy();
    expect(conversation().getByText('The payment step failed: the model was overloaded.')).toBeTruthy();
    expect(conversation().getAllByText('Needs you')).toHaveLength(2);
    expect(filter(/^Needs you/).textContent).toBe('Needs you (2)');

    act(() => main.publish('transcript', [...items, { kind: 'user', id: 6, text: 'Keep the old one, and retry the payment step.' }], { sessionId: root.id }));
    expect(filter(/^Needs you/).textContent).toBe('Needs you (0)');
  });

  it("marks and counts a reply to the user's message reported as needing them, until they write", () => {
    const items: TranscriptItem[] = [
      { kind: 'user', id: 0, text: 'Redesign the checkout', report: { attention: 'needs', note: 'Pick the currency.' } },
      { kind: 'agent', id: 1, text: 'Which currency should it use?', streaming: false },
    ];
    const main = showParent(items);

    expect(conversation().getByText('Redesign the checkout')).toBeTruthy();
    expect(conversation().getByText('Which currency should it use?')).toBeTruthy();
    expect(conversation().getAllByText('Needs you')).toHaveLength(1);
    expect(filter(/^Needs you/).textContent).toBe('Needs you (1)');

    act(() => main.publish('transcript', [...items, { kind: 'user', id: 2, text: 'Euros.' }], { sessionId: root.id }));
    expect(filter(/^Needs you/).textContent).toBe('Needs you (0)');
  });

  it.each(['none', 'update'] as const)("shows a reply to the user's message reported as %s in full, unmarked, even with notifications sent along", (attention) => {
    showParent([
      { kind: 'user', id: 0, text: 'Redesign the checkout', report: { attention, note: 'Cart started.' } },
      { kind: 'agent', id: 1, text: 'I started the cart.', streaming: false },
      { kind: 'user', id: 2, text: 'And the totals?', notifications: finished(cart), report: { attention, note: 'Totals next.' } },
      { kind: 'agent', id: 3, text: 'The totals come next.', streaming: false },
    ]);

    expect(conversation().getByText('I started the cart.')).toBeTruthy();
    expect(conversation().getByText('The totals come next.')).toBeTruthy();
    expect(conversation().queryByRole('button', { name: /update/ })).toBeNull();
    expect(conversation().queryByText('Needs you')).toBeNull();
    expect(filter(/^Needs you/).textContent).toBe('Needs you (0)');
  });

  it("treats a turn ended without a report as an update, its note the start of the Parent session's message", () => {
    showParent([...started, { kind: 'user', id: 2, text: '', notifications: finished(cart) }, { kind: 'agent', id: 3, text: 'The cart is done.\n\nIt has tests too.', streaming: false }]);

    expect(conversation().getByRole('button', { name: /1 update/ }).textContent).toContain('The cart is done.');
    expect(conversation().queryByText('It has tests too.')).toBeNull();
  });

  it("filters the conversation to what needs the user, the open questions of its Sessions too, each shown in the conversation from a link", () => {
    const currency: QuestionItem = { kind: 'question', id: 3, message: 'Which currency?', fields: [{ key: 'q0', type: 'text', title: 'Currency', required: false }], state: 'asked' };
    showParent([
      ...started,
      { kind: 'user', id: 2, text: '', notifications: finished(cart), report: { attention: 'update', note: 'Cart done.' } },
      { kind: 'agent', id: 3, text: 'The cart is done.', streaming: false },
      { kind: 'session-ask', id: 4, sessionId: 9, title: 'Payment', ask: currency },
      { kind: 'user', id: 5, text: '', notifications: finished(cart), report: { attention: 'needs', note: 'Pick the cart API.' } },
      { kind: 'agent', id: 6, text: 'Which cart API should it keep?', streaming: false },
    ]);
    expect(filter(/^Needs you/).textContent).toBe('Needs you (2)');

    fireEvent.click(filter(/^Needs you/));
    expect(conversation().queryByText('I started the cart and the payment step.')).toBeNull();
    expect(conversation().queryByRole('button', { name: /update/ })).toBeNull();
    expect(conversation().getByText('Which currency?')).toBeTruthy();
    expect(conversation().getByText('Which cart API should it keep?')).toBeTruthy();

    fireEvent.click(conversation().getAllByRole('button', { name: 'Show in conversation' })[1]!);
    expect(filter(/^All$/).getAttribute('aria-pressed')).toBe('true');
    expect(conversation().getByText('I started the cart and the payment step.')).toBeTruthy();
  });

  it("marks a turn with a failed Session's news as needing the user even when a question came in during it, and folds one whose question was answered", () => {
    const asked: QuestionItem = { kind: 'question', id: 9, message: 'Which currency?', fields: [{ key: 'q0', type: 'text', title: 'Currency', required: false }], state: 'asked' };
    showParent([
      ...started,
      { kind: 'user', id: 2, text: '', notifications: finished(cart), report: { attention: 'update', note: 'Cart done.' } },
      { kind: 'session-ask', id: 3, sessionId: 9, title: 'Payment', ask: { ...asked, state: 'answered', answer: { q0: 'Euros' } } },
      { kind: 'agent', id: 4, text: 'The cart is done.', streaming: false },
      { kind: 'user', id: 5, text: '', notifications: [{ sessionId: 9, title: 'Payment', kind: 'failed', detail: 'Model overloaded' }] },
      { kind: 'session-ask', id: 6, sessionId: 9, title: 'Payment', ask: asked },
      { kind: 'agent', id: 7, text: 'The payment step failed.', streaming: false },
    ]);

    expect(conversation().getByRole('button', { name: /1 update/ })).toBeTruthy();
    expect(conversation().getAllByText('Needs you')).toHaveLength(1);
    expect(conversation().getByText('The payment step failed.')).toBeTruthy();
    expect(filter(/^Needs you/).textContent).toBe('Needs you (2)');
  });

  it('says when nothing needs the user', () => {
    showParent(started);
    fireEvent.click(filter(/^Needs you/));
    expect(conversation().getByText('Nothing needs you.')).toBeTruthy();
  });

  it("leaves a Session with no Nested sessions as it was: no filter, no quiet log", () => {
    const docs: Session = { ...root, id: 11, title: 'Docs' };
    const main = renderApp(new FakeMain({ projects: [project], sessions: [docs], settings: DEFAULT_SETTINGS }));
    openSession(docs);
    act(() => main.publish('transcript', [{ kind: 'user', id: 0, text: 'Write the cart' }, { kind: 'agent', id: 1, text: 'Cart written.', streaming: false }], { sessionId: docs.id }));
    expect(screen.queryByRole('button', { name: /^Needs you/ })).toBeNull();
    expect(conversation().getByText('Cart written.')).toBeTruthy();
  });
});

describe("Nested sessions' questions and Approval requests in the conversation of their tree's first Session", () => {
  const payment: Session = { ...root, id: 9, title: 'Payment', parentId: root.id, waitingReason: 'question' };
  const address: Session = { ...root, id: 10, title: 'Address', parentId: root.id, waitingReason: 'approval' };
  const currency: QuestionItem = { kind: 'question', id: 3, message: 'Which currency?', fields: [{ key: 'q0', type: 'select', title: 'Currency', required: false, options: [{ value: 'eur', label: 'Euros' }, { value: 'usd', label: 'Dollars' }] }], state: 'asked' };
  const name: QuestionItem = { kind: 'question', id: 5, message: 'What should the form be called?', fields: [{ key: 'q0', type: 'text', title: 'Name', required: false }], state: 'asked' };
  const hosts: ApprovalItem = { kind: 'approval', id: 4, title: '/etc/hosts', tool: 'write', detail: '/etc/hosts', category: 'writeElsewhere', state: 'asked' };
  const conversation = () => within(screen.getByRole('log', { name: 'Conversation' }));

  function showAsks(asks: Array<{ session: Session; ask: Ask }>) {
    const main = renderApp(new FakeMain({ projects: [project], sessions: [root, payment, address], settings: DEFAULT_SETTINGS }));
    openSession(root);
    act(() =>
      main.publish(
        'transcript',
        [{ kind: 'user', id: 0, text: 'Redesign the checkout' }, ...asks.map(({ session, ask }, at) => ({ kind: 'session-ask' as const, id: at + 1, sessionId: session.id, title: session.title, ask }))],
        { sessionId: root.id },
      ),
    );
    return main;
  }

  it("show an Approval request as a card headed by the Session that asks, a link opening it, its decision going to the Session's own", async () => {
    const main = showAsks([{ session: address, ask: hosts }]);

    const card = within(conversation().getByRole('group', { name: 'Approval request from Address' }));
    expect(card.getByText('/etc/hosts')).toBeTruthy();
    fireEvent.change(card.getByRole('textbox', { name: 'Message to the agent if you deny it' }), { target: { value: 'Not there.' } });
    await act(async () => fireEvent.click(card.getByRole('button', { name: 'Deny' })));
    expect(main.calls('sessions.approve')).toEqual([{ id: address.id, itemId: hosts.id, decision: 'deny', message: 'Not there.' }]);

    fireEvent.click(card.getByRole('button', { name: 'Open Address' }));
    expect(within(screen.getByRole('region', { name: 'Session header' })).getByText('Address')).toBeTruthy();
  });

  it("show a question as a card answered in place, its answer going to the Session's own, leaving the first Session's composer to it", async () => {
    const main = showAsks([{ session: payment, ask: currency }]);

    const card = within(conversation().getByRole('group', { name: 'Question from Payment' }));
    expect(card.getByText('Which currency?')).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Prompt' }).getAttribute('aria-placeholder')).not.toMatch(/answer/i);
    await act(async () => {
      fireEvent.pointerDown(card.getByRole('radio', { name: 'Euros' }));
      fireEvent.click(card.getByRole('radio', { name: 'Euros' }));
    });
    expect(main.calls('sessions.answer')).toEqual([]);
    await act(async () => fireEvent.keyDown(card.getByRole('radio', { name: 'Euros' }), { key: '2', code: 'Digit2' }));
    expect((card.getByRole('radio', { name: 'Dollars' }) as HTMLInputElement).checked).toBe(true);
    await act(async () => fireEvent.click(card.getByRole('button', { name: 'Answer' })));
    expect(main.calls('sessions.answer')).toEqual([{ id: payment.id, itemId: currency.id, answer: { q0: 'usd' } }]);
  });

  it('take a written answer in the card itself, sent with Enter or Answer', async () => {
    for (const send of ['Enter', 'Answer']) {
      const main = showAsks([{ session: payment, ask: name }]);

      const card = within(conversation().getByRole('group', { name: 'Question from Payment' }));
      fireEvent.change(card.getByRole('textbox', { name: 'Your answer' }), { target: { value: 'Payment step' } });
      await act(async () => (send === 'Enter' ? fireEvent.submit(card.getByRole('textbox', { name: 'Your answer' })) : fireEvent.click(card.getByRole('button', { name: 'Answer' }))));
      expect(main.calls('sessions.answer')).toEqual([{ id: payment.id, itemId: name.id, answer: { q0: 'Payment step' } }]);
      cleanup();
    }
  });

  it("drops what was typed in the card once its question got another answer or went on in the Session's own conversation", async () => {
    const currencyOrOwn: QuestionItem = {
      ...currency,
      fields: [
        { key: 'q0', type: 'select', title: 'Currency', required: false, options: [{ value: 'eur', label: 'Euros' }, { value: 'usd', label: 'Dollars' }] },
        { key: 'q0_custom', type: 'text', title: 'Currency (other)', required: false },
      ],
    };
    const main = showAsks([{ session: payment, ask: currencyOrOwn }]);
    act(() => main.publish('transcript', [{ kind: 'user', id: 0, text: 'Pay' }, currencyOrOwn], { sessionId: payment.id }));
    const card = () => within(conversation().getByRole('group', { name: 'Question from Payment' }));
    const field = () => card().getByRole('textbox', { name: 'Your answer' }) as HTMLInputElement;
    fireEvent.change(field(), { target: { value: 'Yen' } });
    openFromSidebar('Payment');
    openFromSidebar(root.title);
    expect(field().value).toBe('Yen');
    openFromSidebar('Payment');
    await act(async () => fireEvent.click(within(screen.getByRole('form', { name: 'Composer' })).getByRole('radio', { name: 'Dollars' })));
    openFromSidebar(root.title);
    expect(field().value).toBe('');
    await act(async () => fireEvent.click(card().getByRole('button', { name: 'Answer' })));
    expect(main.calls('sessions.answer')).toEqual([{ id: payment.id, itemId: currencyOrOwn.id, answer: { q0: 'usd' } }]);
  });

  it('keep an answer typed before going back once, so removing it leaves nothing to send', async () => {
    const twoNotes: QuestionItem = { ...name, fields: [{ key: 'q0', type: 'text', title: 'Name', required: false }, { key: 'q1', type: 'text', title: 'Notes', required: false }] };
    const main = showAsks([{ session: payment, ask: twoNotes }]);
    const card = within(conversation().getByRole('group', { name: 'Question from Payment' }));
    const click = (button: string) => act(async () => fireEvent.click(card.getByRole('button', { name: button })));
    await click('Next');
    fireEvent.change(card.getByRole('textbox', { name: 'Your answer' }), { target: { value: 'draft note' } });
    await click('Back');
    await click('Next');
    expect(card.getByText('draft note')).toBeTruthy();
    expect((card.getByRole('textbox', { name: 'Your answer' }) as HTMLInputElement).value).toBe('');
    await click('Remove your answer');
    await click('Send no answers');
    expect(main.calls('sessions.answer')).toEqual([{ id: payment.id, itemId: twoNotes.id, answer: {} }]);
  });

  it('show them answered once they are, with nothing left to decide', () => {
    showAsks([
      { session: payment, ask: { ...currency, state: 'answered', answer: { q0: 'eur' } } },
      { session: address, ask: { ...hosts, state: 'denied' } },
    ]);

    const question = within(conversation().getByRole('group', { name: 'Question from Payment' }));
    expect(question.getByText('Answered')).toBeTruthy();
    expect(question.getByText('Euros')).toBeTruthy();
    expect(question.queryByRole('radio')).toBeNull();
    const approval = within(conversation().getByRole('group', { name: 'Approval request from Address' }));
    expect(approval.getByText('Denied')).toBeTruthy();
    expect(approval.queryByRole('button', { name: 'Deny' })).toBeNull();
  });
});

describe('Session trees in the sidebar', () => {
  const inbox = () => within(screen.getByRole('complementary', { name: 'Inbox' }));
  const mergeRequest = (number: number) => ({ number, url: `https://github.com/acme/billing-api/pull/${number}` });
  const task = (id: number, title: string, change: Partial<Session> = {}): Session => ({ ...root, id, title, parentId: root.id, treeId: root.id, branch: `loom/task-${id}`, status: 'working', waitingReason: undefined, unread: false, createdAt: id, updatedAt: id, ...change });
  const titles = (list: HTMLElement) => within(list).getAllByRole('listitem').map((item) => item.getAttribute('aria-label'));
  const rows = (list: HTMLElement) => [...list.children].map((item) => item.getAttribute('aria-label'));
  const tree = () => inbox().queryByRole('list', { name: `${root.title}’s Session tree` });
  const header = () => inbox().getByRole('button', { name: new RegExp(`^${root.title}`), expanded: true });
  const inboxNumber = () => inbox().getByText(/^Inbox\d+$/).textContent?.trim();

  it('groups several Sessions of one tree in a section under a header named after its first Session, Nested sessions of Nested sessions too, and collapses and expands it', () => {
    const sessions = [
      { ...root, updatedAt: 1 },
      task(9, 'Cart', { status: 'waiting', waitingReason: 'finished', updatedAt: 9 }),
      task(10, 'Payment'),
      task(12, 'Cart totals', { parentId: 9, status: 'waiting', waitingReason: 'question', updatedAt: 12 }),
    ];
    renderApp(new FakeMain({ projects: [project], sessions, settings: DEFAULT_SETTINGS }));

    expect(rows(inbox().getByRole('list', { name: 'Inbox' }))).toEqual([root.title]);
    expect(titles(tree()!)).toEqual(['Cart totals', 'Cart', root.title]);
    const head = header();
    expect(head.textContent).toContain('3');

    fireEvent.click(head);

    expect(tree()).toBeNull();
    expect(inbox().getByRole('button', { name: new RegExp(`^${root.title}`), expanded: false })).toBeTruthy();
    fireEvent.click(inbox().getByRole('button', { name: new RegExp(`^${root.title}`), expanded: false }));
    expect(titles(tree()!)).toEqual(['Cart totals', 'Cart', root.title]);
    fireEvent.click(within(tree()!).getByRole('button', { name: 'Cart totals' }));
    expect(within(screen.getByRole('region', { name: 'Session header' })).getByText('Cart totals')).toBeTruthy();
  });

  it('shows the Project’s avatar on each Session of a tree, not on its header', () => {
    renderApp(new FakeMain({ projects: [project], sessions: [root, task(9, 'Cart', { status: 'waiting', waitingReason: 'finished' })], settings: DEFAULT_SETTINGS }));

    const items = within(tree()!).getAllByRole('listitem');

    expect(items).toHaveLength(2);
    for (const item of items) expect(within(item).getByTitle(project.name).querySelector('.proj-avatar')).not.toBeNull();
    expect(header().querySelector('.proj-avatar')).toBeNull();
  });

  it('shows a lone Session of a tree in a section as a plain row, its first Session too, and never groups the Archived section', () => {
    const sessions = [root, task(10, 'Payment'), task(8, 'Spec', { status: 'archived', updatedAt: 8 }), task(9, 'Cart', { status: 'archived', updatedAt: 9 })];
    renderApp(new FakeMain({ projects: [project], sessions, settings: DEFAULT_SETTINGS }));
    for (const section of ['Working', 'Archived']) fireEvent.click(inbox().getByRole('button', { name: section }));

    expect(rows(inbox().getByRole('list', { name: 'Inbox' }))).toEqual([root.title]);
    expect(rows(inbox().getByRole('list', { name: 'Working' }))).toEqual(['Payment']);
    expect(rows(inbox().getByRole('list', { name: 'Archived' }))).toEqual(['Cart', 'Spec']);
    expect(tree()).toBeNull();
    expect(inbox().queryAllByRole('button', { name: new RegExp(`^${root.title}`) }).filter((b) => b.hasAttribute('aria-expanded'))).toEqual([]);
  });

  it('puts Nested sessions, and the first Session, in the Inbox and its sections by the rules of any Session, and counts each in the Inbox number', () => {
    const later = Date.now() + 3_600_000;
    const sessions = [
      { ...root, status: 'working' as const, waitingReason: undefined },
      task(9, 'Cart', { status: 'waiting', waitingReason: 'approval', updatedAt: 9 }),
      task(10, 'Payment', { status: 'waiting', waitingReason: 'finished', mergeRequest: mergeRequest(10), mergeRequestState: 'open' }),
      task(11, 'Address', { status: 'waiting', waitingReason: 'question', snoozedUntil: later }),
      task(12, 'Totals', { status: 'waiting', waitingReason: 'finished', updatedAt: 12 }),
    ];
    const main = renderApp(new FakeMain({ projects: [project], sessions, settings: DEFAULT_SETTINGS }));
    for (const section of ['Pending approval', 'Snoozed', 'Working']) fireEvent.click(inbox().getByRole('button', { name: section }));

    expect(titles(tree()!)).toEqual(['Cart', 'Totals']);
    expect(inboxNumber()).toBe('Inbox1 blocked2');
    expect(rows(inbox().getByRole('list', { name: 'Pending approval' }))).toEqual(['Payment']);
    expect(rows(inbox().getByRole('list', { name: 'Snoozed' }))).toEqual(['Address']);
    expect(rows(inbox().getByRole('list', { name: 'Working' }))).toEqual([root.title]);

    act(() => main.publish('sessions', [{ ...root, mergeRequest: mergeRequest(38), mergeRequestState: 'open' }, ...sessions.slice(1)]));

    expect(titles(inbox().getByRole('list', { name: 'Pending approval' }))).toEqual(expect.arrayContaining([root.title, 'Payment']));
  });

  it('steps with j and counts with Ctrl+1…9 through the Inbox in the order it shows, a tree led by its blocked Session, before a Session newer than some of its members', () => {
    const other: Session = { ...root, id: 20, title: 'Fix login', branch: 'loom/fix-login', createdAt: 20, updatedAt: 20 };
    const sessions = [{ ...root, updatedAt: 30 }, task(9, 'Cart', { status: 'waiting', waitingReason: 'approval', updatedAt: 10 }), other];
    renderApp(new FakeMain({ projects: [project], sessions, settings: DEFAULT_SETTINGS }));
    const current = () => inbox().queryAllByRole('button', { current: true }).map((b) => b.getAttribute('aria-label'));

    const stepped = [1, 2, 3].map(() => {
      fireEvent.keyDown(document.body, { key: 'j' });
      return current();
    });
    expect(stepped).toEqual([['Cart'], [root.title], ['Fix login']]);

    fireEvent.keyDown(document.body, { key: '2', code: 'Digit2', ctrlKey: true });
    expect(current()).toEqual([root.title]);
  });

  it('collapses a tree holding the open Session when its header is clicked, and opens it again when a key steps into it', () => {
    const other: Session = { ...root, id: 20, title: 'Fix login', branch: 'loom/fix-login', createdAt: 20, updatedAt: 5 };
    const sessions = [{ ...root, updatedAt: 30 }, task(9, 'Cart', { status: 'waiting', waitingReason: 'approval', updatedAt: 10 }), other];
    renderApp(new FakeMain({ projects: [project], sessions, settings: DEFAULT_SETTINGS }));
    fireEvent.click(within(tree()!).getByRole('button', { name: 'Cart' }));

    fireEvent.click(header());

    expect(tree()).toBeNull();
    fireEvent.keyDown(document.body, { key: '2', code: 'Digit2', ctrlKey: true });
    expect(titles(tree()!)).toEqual(['Cart', root.title]);
  });
});

describe("a Session's Nested sessions chip and Panel", () => {
  const mergeRequest = (number: number) => ({ number, url: `https://github.com/acme/billing-api/pull/${number}` });
  const task = (id: number, title: string, change: Partial<Session> = {}): Session => ({ ...root, id, title, parentId: root.id, branch: `loom/task-${id}`, status: 'working', waitingReason: undefined, unread: false, createdAt: id, updatedAt: id, ...change });
  const glance = () => within(screen.getByRole('group', { name: 'Session at a glance' }));
  const sessions = [
    root,
    task(8, 'Spec', { status: 'archived' }),
    task(9, 'Cart', { status: 'waiting', waitingReason: 'finished', mergeRequest: mergeRequest(41) }),
    task(10, 'Payment', { status: 'waiting', waitingReason: 'approval' }),
    task(11, 'Address'),
  ];

  it('shows its own Nested sessions, a dot for each unarchived one then how many in all, and opens the Nested sessions Panel listing them with status, what each waits on, branch and Merge request', () => {
    renderApp(new FakeMain({ projects: [project], sessions: [...sessions, task(12, 'Cart totals', { parentId: 9 })], settings: DEFAULT_SETTINGS }));
    openSession(root);
    const chip = glance().getByRole('button', { name: 'Show its Nested sessions: 4 Nested sessions' });
    expect(chip.textContent).toBe('4 Nested sessions');
    expect([...chip.querySelectorAll('.dots > i')].map((dot) => dot.getAttribute('title'))).toEqual(['Cart', 'Payment', 'Address']);

    fireEvent.click(chip);

    const panel = within(screen.getByRole('tabpanel', { name: 'Nested sessions' }));
    const rows = panel.getAllByRole('listitem');
    expect(rows.map((row) => row.getAttribute('aria-label'))).toEqual(['Cart', 'Payment', 'Address', 'Spec']);
    expect(within(rows[3]!).getByText('Archived')).toBeTruthy();
    const cart = within(rows[0]!);
    expect(cart.getByRole('img', { name: 'Finished' })).toBeTruthy();
    expect(cart.getByText('loom/task-9')).toBeTruthy();
    expect(cart.getByTitle('Merge request').textContent).toBe('#41');
    expect(within(rows[1]!).getByText('Needs approval')).toBeTruthy();
    expect(within(rows[2]!).getByText('Working')).toBeTruthy();
    expect(panel.getByText('Running 1')).toBeTruthy();

    fireEvent.click(within(rows[1]!).getByRole('button', { name: 'Payment' }));

    expect(within(screen.getByRole('region', { name: 'Session header' })).getByText('Payment')).toBeTruthy();
  });

  it('shows only how many once they are all archived', () => {
    renderApp(new FakeMain({ projects: [project], sessions: [root, task(8, 'Spec', { status: 'archived' })], settings: DEFAULT_SETTINGS }));
    openSession(root);

    const chip = glance().getByRole('button', { name: 'Show its Nested sessions: 1 Nested session' });
    expect(chip.querySelector('.dots')).toBeNull();
  });

  it('is left off a Session with no Nested sessions, even while the experiment is on', () => {
    const plain: Session = { ...root, id: 20, title: 'Fix the login bug' };
    renderApp(new FakeMain({ projects: [project], sessions: [...sessions, plain], settings: { ...DEFAULT_SETTINGS, nestedSessions: true } }));
    openSession(plain);

    expect(glance().queryByRole('button', { name: /Nested sessions/ })).toBeNull();
  });

  it("counts only the Session's own tokens in the usage chip's detail, never its Nested sessions'", () => {
    const used = (tokens: number) => ({ usage: { tokens, reportedCost: 0, workingMs: 0 } });
    const withUsage = [{ ...root, ...used(200_000) }, task(8, 'Spec', { status: 'archived', ...used(300_000) }), task(9, 'Cart', used(700_000)), task(10, 'Payment')];
    renderApp(new FakeMain({ projects: [project], sessions: withUsage, settings: DEFAULT_SETTINGS }));
    openSession(root);

    fireEvent.click(glance().getByRole('button', { name: /^Context/ }));

    const usage = screen.getByRole('dialog', { name: 'Usage' }).textContent;
    expect(usage).toContain('200k tokens');
    expect(usage).not.toMatch(/by its (Nested )?Sessions|in all/);
  });
});

describe('archiving or deleting a Session with Nested sessions', () => {
  const task = (id: number, title: string, change: Partial<Session> = {}): Session => ({ ...root, id, title, parentId: root.id, workingCopy: { kind: 'worktree', path: `/home/dev/loom/worktrees/billing-api/task-${id}` }, branch: `loom/task-${id}`, status: 'working', waitingReason: undefined, createdAt: id, updatedAt: id, ...change });
  const sessions = [root, task(8, 'Spec', { status: 'archived' }), task(9, 'Cart'), task(10, 'Totals', { status: 'waiting', waitingReason: 'finished', parentId: 9 })];
  const uncommitted = { uncommitted: true, unpushedCommits: 0, detached: false };
  const fromMenu = (item: string) => {
    openSession(root);
    fireEvent.click(within(screen.getByRole('region', { name: 'Session header' })).getByRole('button', { name: 'More actions' }));
    fireEvent.click(within(screen.getByRole('menu', { name: 'Session actions' })).getByRole('menuitem', { name: item }));
  };
  const listed = (dialog: HTMLElement) => within(within(dialog).getByRole('list', { name: 'Its Nested sessions' })).getAllByRole('listitem').map((i) => i.textContent);

  it('asks first, listing its unarchived Nested sessions and theirs, and archives them all once confirmed, or none on Cancel', async () => {
    const main = renderApp(new FakeMain({ projects: [project], sessions, settings: DEFAULT_SETTINGS }));

    fromMenu('Archive');

    const dialog = await screen.findByRole('alertdialog', { name: 'Archive “Checkout redesign” and its 2 Nested sessions?' });
    expect(listed(dialog)).toEqual(['Cart (Working, stopped first)', 'Totals']);
    expect(dialog.textContent).toContain('Reopening it leaves them archived.');
    expect(within(dialog).getAllByRole('button').map((b) => b.textContent)).toEqual(['Cancel', 'Archive']);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(main.calls('sessions.archive')).toEqual([]);

    fromMenu('Archive');
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Archive' }));

    await waitFor(() => expect(main.calls('sessions.archive')).toEqual([{ id: root.id }]));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(await screen.findByText('Archived “Checkout redesign” and its 2 Nested sessions')).toBeTruthy();
  });

  it('archives a Session whose Nested sessions are all archived without asking', async () => {
    const main = renderApp(new FakeMain({ projects: [project], sessions: [root, task(8, 'Spec', { status: 'archived' })], settings: DEFAULT_SETTINGS }));

    fromMenu('Archive');

    await waitFor(() => expect(main.calls('sessions.archive')).toEqual([{ id: root.id }]));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it("says which worktrees have unsaved work, up front or once held back, and archives them all as the user chooses", async () => {
    const main = renderApp(
      new FakeMain(
        { projects: [project], sessions, settings: DEFAULT_SETTINGS },
        {
          'sessions.unsavedWork': ({ id }) => (id === 9 ? uncommitted : null),
          'sessions.archive': ({ commitWork }) =>
            commitWork
              ? { archived: true }
              : { archived: false, unsavedWork: { uncommitted: true, unpushedCommits: 2, detached: false }, heldBack: [{ sessionId: 9, title: 'Cart', unsavedWork: uncommitted }, { sessionId: root.id, title: root.title, unsavedWork: { uncommitted: false, unpushedCommits: 2, detached: false } }] },
        },
      ),
    );

    fromMenu('Archive');

    const dialog = await screen.findByRole('alertdialog', { name: 'Archive “Checkout redesign” and its 2 Nested sessions?' });
    const unsaved = () => within(within(dialog).getByRole('list', { name: 'Unsaved work' })).getAllByRole('listitem').map((i) => i.textContent);
    await waitFor(() => expect(unsaved()).toEqual(['Cart: uncommitted changes']));
    expect(within(dialog).queryByRole('button', { name: 'Archive' })).toBeNull();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Commit and archive' }));

    await waitFor(() => expect(main.calls('sessions.archive')).toEqual([{ id: root.id, commitWork: true }]));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });

  it('shows what was held back when archiving found unsaved work it did not know of', async () => {
    const heldBack = [{ sessionId: 9, title: 'Cart', unsavedWork: uncommitted }, { sessionId: root.id, title: root.title, unsavedWork: { uncommitted: false, unpushedCommits: 2, detached: false } }];
    renderApp(new FakeMain({ projects: [project], sessions, settings: DEFAULT_SETTINGS }, { 'sessions.archive': () => ({ archived: false, unsavedWork: { uncommitted: true, unpushedCommits: 2, detached: false }, heldBack }) }));

    fromMenu('Archive');
    const dialog = await screen.findByRole('alertdialog', { name: 'Archive “Checkout redesign” and its 2 Nested sessions?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Archive' }));

    const held = await screen.findByRole('alertdialog', { name: 'Archive “Checkout redesign” and its 2 Nested sessions?' });
    await waitFor(() => expect(within(within(held).getByRole('list', { name: 'Unsaved work' })).getAllByRole('listitem').map((i) => i.textContent)).toEqual(['Cart: uncommitted changes', 'Checkout redesign: 2 unpushed commits']));
    expect(within(held).getByRole('button', { name: 'Discard and archive' })).toBeTruthy();
  });

  it('asks before deleting it, listing its unarchived Nested sessions and theirs and saying its archived ones go too', async () => {
    const main = renderApp(new FakeMain({ projects: [project], sessions, settings: DEFAULT_SETTINGS }));

    fromMenu('Delete…');

    const dialog = await screen.findByRole('alertdialog', { name: 'Delete “Checkout redesign” and its 3 Nested sessions?' });
    expect(listed(dialog)).toEqual(['Cart (Working, stopped first)', 'Totals']);
    expect(dialog.textContent).toContain('Its 1 archived Nested session is deleted too.');
    expect(dialog.textContent).toMatch(/can't be undone/);

    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(main.calls('sessions.delete')).toEqual([{ id: root.id }]));
  });
});
