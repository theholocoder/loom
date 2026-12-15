import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import { type ApprovalItem, type Ask, type Project, type QuestionItem, type Session, type TranscriptItem } from '../../src/shared/api';
import { DEFAULT_SETTINGS } from '../../src/shared/settings';
import { LEAD_INSTRUCTIONS_MAX } from '../../src/shared/leads';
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

const lead: Session = {
  id: 7,
  projectId: 1,
  title: 'Checkout redesign',
  workingCopy: { kind: 'worktree', path: '/home/dev/loom/worktrees/billing-api/checkout-redesign' },
  branch: 'loom/checkout-redesign',
  agent: 'OpenCode',
  status: 'waiting',
  waitingReason: 'finished',
  lead: true,
  unread: false,
  createdAt: 1,
  updatedAt: 1,
};

function openSession(session: Session) {
  openFromSidebar(session.title);
  return screen.getByRole('region', { name: 'Session header' });
}

describe('Settings: Experimental', () => {
  it('has Leads off until ticked', () => {
    const main = renderApp(new FakeMain());
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    settingsPage('Experimental');
    const box = screen.getByRole('checkbox', { name: 'Leads' }) as HTMLInputElement;
    expect(box.checked).toBe(false);

    fireEvent.click(box);

    expect(main.calls('settings.set')).toEqual([{ leads: true }]);
  });

  it('offers the default Lead instructions only while Leads are on, and saves them', async () => {
    const main = renderApp(new FakeMain());
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    settingsPage('Experimental');
    expect(screen.queryByRole('textbox', { name: 'Lead instructions' })).toBeNull();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Leads' }));
    const field = await screen.findByRole('textbox', { name: 'Lead instructions' });
    fireEvent.change(field, { target: { value: 'Write the spec first, then the tasks.' } });
    fireEvent.blur(field);

    await waitFor(() => expect(main.calls('settings.set')).toEqual([{ leads: true }, { leadInstructions: 'Write the spec first, then the tasks.' }]));
  });

  it("offers how many of a Lead's Sessions run at once only while Leads are on, 4 until changed, and saves it", async () => {
    const main = renderApp(new FakeMain());
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    settingsPage('Experimental');
    expect(screen.queryByRole('textbox', { name: 'Sessions a Lead runs at once' })).toBeNull();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Leads' }));
    const field = (await screen.findByRole('textbox', { name: 'Sessions a Lead runs at once' })) as HTMLInputElement;
    expect(field.value).toBe('4');
    fireEvent.change(field, { target: { value: '2' } });
    fireEvent.blur(field);

    await waitFor(() => expect(main.calls('settings.set')).toEqual([{ leads: true }, { leadRunningLimit: 2 }]));
  });

  it('refuses default Lead instructions past their longest, unsent', () => {
    const main = renderApp(new FakeMain({ settings: { ...DEFAULT_SETTINGS, leads: true } }));
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    settingsPage('Experimental');
    const field = screen.getByRole('textbox', { name: 'Lead instructions' });

    fireEvent.change(field, { target: { value: 'x'.repeat(LEAD_INSTRUCTIONS_MAX + 1) } });
    fireEvent.blur(field);

    expect(screen.getByRole('alert').textContent).toContain(`at most ${LEAD_INSTRUCTIONS_MAX.toLocaleString('en')} characters`);
    expect(main.calls('settings.set')).toEqual([]);
  });
});

describe("a Project's Lead instructions", () => {
  function openProject(main: FakeMain) {
    renderApp(main);
    fireEvent.click(screen.getByRole('button', { name: 'Projects' }));
    return screen.getByRole('dialog', { name: 'Projects' });
  }

  it('are offered only while Leads are on', () => {
    const page = openProject(new FakeMain({ projects: [project] }));

    expect(within(page).queryByRole('textbox', { name: 'Lead instructions' })).toBeNull();
  });

  it("fall back to the default in Settings, shown until the Project has its own, and go back to it when emptied", async () => {
    const main = new FakeMain({ projects: [project], settings: { ...DEFAULT_SETTINGS, leads: true, leadInstructions: 'Write the spec first.' } });
    const field = within(openProject(main)).getByRole('textbox', { name: 'Lead instructions' }) as HTMLTextAreaElement;
    expect(field.value).toBe('');
    expect(field.placeholder).toBe('Write the spec first.');

    fireEvent.change(field, { target: { value: 'Review each Merge request before telling me.' } });
    fireEvent.blur(field);
    await waitFor(() => expect(main.calls('projects.edit')).toEqual([{ id: 1, leadInstructions: 'Review each Merge request before telling me.' }]));

    fireEvent.change(field, { target: { value: ' ' } });
    fireEvent.blur(field);
    await waitFor(() => expect(main.calls('projects.edit')).toContainEqual({ id: 1, leadInstructions: null }));
  });
});

describe('starting a Lead', () => {
  it('offers no Lead switch while Leads are off', () => {
    renderApp(new FakeMain({ projects: [project] }));

    expect(within(startNewSession()).queryByRole('switch', { name: 'Lead' })).toBeNull();
  });

  it('starts a Lead when the Lead switch is on', async () => {
    const main = renderApp(new FakeMain({ projects: [project], settings: { ...DEFAULT_SETTINGS, leads: true } }, { 'sessions.start': () => lead }));
    const pane = startNewSession();
    const toggle = within(pane).getByRole('switch', { name: 'Lead' });
    expect(toggle.getAttribute('aria-checked')).toBe('false');

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(within(pane).getByRole('radio', { name: 'Stay on current branch' }));
    typeIn(within(pane).getByRole('textbox', { name: 'Prompt' }), 'Follow the billing issues');
    fireEvent.click(within(pane).getByRole('button', { name: 'Send' }));

    await waitFor(() =>
      expect(main.calls('sessions.start')).toEqual([{ projectId: 1, workingCopy: 'checkout', agent: 'OpenCode', approvalMode: 'supervised', lead: true, prompt: 'Follow the billing issues' }]),
    );
  });
});

describe("a Lead's header", () => {
  it('says it is a Lead, with Leads turned off too', () => {
    const plain: Session = { ...lead, id: 8, title: 'Fix the login bug', lead: undefined };
    renderApp(new FakeMain({ projects: [project], sessions: [lead, plain] }));

    expect(within(openSession(lead)).getByText('Lead')).toBeTruthy();
    expect(within(openSession(plain)).queryByText('Lead')).toBeNull();
  });
});

describe('making a Session a Lead', () => {
  const plain: Session = { ...lead, id: 8, title: 'Fix the login bug', lead: undefined };
  const menuItems = () => within(screen.getByRole('menu')).getAllByRole('menuitem').map((item) => item.textContent);

  it("is offered in a Session's menu while Leads are on, and makes it one after a confirmation saying it can't be undone", async () => {
    const main = renderApp(new FakeMain({ projects: [project], sessions: [plain], settings: { ...DEFAULT_SETTINGS, leads: true } }));
    fireEvent.contextMenu(openSession(plain));
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Make Lead…' }));

    const dialog = within(screen.getByRole('alertdialog', { name: 'Make “Fix the login bug” a Lead?' }));
    expect(dialog.getByText(/keeps its conversation, working copy, branch and Approval mode/).textContent).toContain("can't be undone");
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    expect(main.calls('sessions.makeLead')).toEqual([]);

    fireEvent.contextMenu(screen.getByRole('region', { name: 'Session header' }));
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Make Lead…' }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Make Lead' }));

    await waitFor(() => expect(main.calls('sessions.makeLead')).toEqual([{ id: plain.id }]));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(within(screen.getByRole('region', { name: 'Session header' })).getByText('Lead')).toBeTruthy();
    expect(within(screen.getByRole('group', { name: 'What was done' })).getByText('“Fix the login bug” is a Lead now.')).toBeTruthy();
  });

  it("isn't offered on a Lead, a Lead's Session, an archived Session, or while Leads are off", () => {
    const task: Session = { ...plain, id: 9, title: 'Spec the cart', leadId: lead.id };
    const archived: Session = { ...plain, id: 10, title: 'Old work', status: 'archived', waitingReason: undefined };
    const on = renderApp(new FakeMain({ projects: [project], sessions: [lead, task, archived], settings: { ...DEFAULT_SETTINGS, leads: true } }));
    for (const session of [lead, archived]) {
      fireEvent.contextMenu(openSession(session));
      expect(menuItems()).not.toContain('Make Lead…');
      fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    }
    act(() => on.publish('sessions', [lead, { ...task, status: 'waiting', waitingReason: 'approval' }, archived]));
    fireEvent.contextMenu(openSession(task));
    expect(menuItems()).not.toContain('Make Lead…');
    cleanup();

    renderApp(new FakeMain({ projects: [project], sessions: [plain], settings: DEFAULT_SETTINGS }));
    fireEvent.contextMenu(openSession(plain));
    expect(menuItems()).not.toContain('Make Lead…');
  });

  it('shows a "Became a Lead" divider in the conversation', () => {
    const main = renderApp(new FakeMain({ projects: [project], sessions: [lead], settings: DEFAULT_SETTINGS }));
    openSession(lead);
    act(() => main.publish('transcript', [{ kind: 'user', id: 0, text: 'Build the checkout' }, { kind: 'agent', id: 1, text: 'Done.', streaming: false }, { kind: 'became-lead', id: 2 }], { sessionId: lead.id }));

    expect(screen.getByRole('separator', { name: 'Became a Lead' }).textContent).toBe('Became a Lead');
  });
});

describe('a Session a Lead started', () => {
  const task = (id: number, title: string): Session => ({ ...lead, id, title, lead: undefined, leadId: lead.id, status: 'working', waitingReason: undefined, createdAt: id });
  const toast = () => within(screen.getByRole('group', { name: 'What was done' }));

  it('is told in a toast, Open showing it', () => {
    const main = renderApp(new FakeMain({ projects: [project], sessions: [lead, task(8, 'Spec the checkout steps')], settings: DEFAULT_SETTINGS }));
    expect(screen.queryByRole('group', { name: 'What was done' })).toBeNull();

    act(() => main.publish('sessions', [lead, task(8, 'Spec the checkout steps'), task(9, 'Checkout spec')]));

    expect(toast().getByText('“Checkout redesign” started “Checkout spec”.')).toBeTruthy();
    fireEvent.click(toast().getByRole('button', { name: 'Open' }));
    expect(within(screen.getByRole('region', { name: 'Session header' })).getByText('Checkout spec')).toBeTruthy();
  });

  it('counts them when the Lead started several at once', () => {
    const main = renderApp(new FakeMain({ projects: [project], sessions: [lead], settings: DEFAULT_SETTINGS }));

    act(() => main.publish('sessions', [lead, task(8, 'Cart'), task(9, 'Payment')]));

    expect(toast().getByText('“Checkout redesign” started 2 Sessions.')).toBeTruthy();
    expect(toast().queryByRole('button', { name: 'Open' })).toBeNull();
  });
});

describe('a Session a Lead messaged, stopped or archived', () => {
  const cart: Session = { ...lead, id: 8, title: 'Cart', lead: undefined, leadId: lead.id, status: 'waiting', waitingReason: 'stopped' };
  const toast = () => within(screen.getByRole('group', { name: 'What was done' }));

  it('is told in a toast, Open showing it', () => {
    const main = renderApp(new FakeMain({ projects: [project], sessions: [lead, cart], settings: DEFAULT_SETTINGS }));

    act(() => main.publish('leadAction', { kind: 'stopped', leadId: lead.id, sessionId: cart.id }));

    expect(toast().getByText('“Checkout redesign” stopped “Cart”.')).toBeTruthy();
    fireEvent.click(toast().getByRole('button', { name: 'Open' }));
    expect(within(screen.getByRole('region', { name: 'Session header' })).getByText('Cart')).toBeTruthy();
  });

  it('says when it sent one a message', () => {
    const main = renderApp(new FakeMain({ projects: [project], sessions: [lead, cart], settings: DEFAULT_SETTINGS }));

    act(() => main.publish('leadAction', { kind: 'messaged', leadId: lead.id, sessionId: cart.id }));

    expect(toast().getByText('“Checkout redesign” sent a message to “Cart”.')).toBeTruthy();
  });

  it('says when it archived one', () => {
    const main = renderApp(new FakeMain({ projects: [project], sessions: [lead, { ...cart, status: 'archived' }], settings: DEFAULT_SETTINGS }));

    act(() => main.publish('leadAction', { kind: 'archived', leadId: lead.id, sessionId: cart.id }));

    expect(toast().getByText('“Checkout redesign” archived “Cart”.')).toBeTruthy();
  });
});

describe('Lead notifications in the Lead’s conversation', () => {
  const cart: Session = { ...lead, id: 8, title: 'Cart', lead: undefined, leadId: lead.id };

  it('show only as a label on the turn they started, a line per Session naming what happened, its name opening it', () => {
    const main = renderApp(new FakeMain({ projects: [project], sessions: [lead, cart], settings: DEFAULT_SETTINGS }));
    openSession(lead);
    const notifications = [
      { sessionId: 8, title: 'Cart', kind: 'finished' as const },
      { sessionId: 9, title: 'Payment', kind: 'question' as const, detail: 'Which currency?' },
      { sessionId: 8, title: 'Cart', kind: 'message' as const, detail: 'Use euros.' },
    ];
    act(() => main.publish('transcript', [{ kind: 'user', id: 0, text: 'Lead the checkout redesign' }, { kind: 'user', id: 1, text: '', notifications, report: { attention: 'needs', note: 'Payment asks.' } }, { kind: 'agent', id: 2, text: 'The cart is done.', streaming: false }], { sessionId: lead.id }));

    const conversation = within(screen.getByRole('main', { name: 'Session' }));
    expect(conversation.getAllByText(/^(finished|asked a question|got a message from you)$/).map((line) => line.parentElement!.textContent)).toEqual(['Cartfinished', 'Paymentasked a question', 'Cartgot a message from you']);
    expect(conversation.queryByText('Which currency?')).toBeNull();
    expect(conversation.queryByText(/Lead notification/)).toBeNull();
    fireEvent.click(conversation.getAllByRole('button', { name: 'Cart' })[0]!);
    expect(within(screen.getByRole('region', { name: 'Session header' })).getByText('Cart')).toBeTruthy();
  });

  it('sit above the message the user sent with them', () => {
    const main = renderApp(new FakeMain({ projects: [project], sessions: [lead, cart], settings: DEFAULT_SETTINGS }));
    openSession(lead);
    act(() => main.publish('transcript', [{ kind: 'user', id: 0, text: 'Then the payment step.', notifications: [{ sessionId: 8, title: 'Cart', kind: 'failed', detail: 'Model overloaded' }] }], { sessionId: lead.id }));

    const conversation = within(screen.getByRole('main', { name: 'Session' }));
    expect(conversation.getByText('failed').parentElement!.textContent).toBe('Cartfailed');
    expect(conversation.getByText('Then the payment step.')).toBeTruthy();
  });

  it('say when they paused, and how to resume them', () => {
    const main = renderApp(new FakeMain({ projects: [project], sessions: [lead], settings: DEFAULT_SETTINGS }));
    openSession(lead);
    act(() => main.publish('transcript', [{ kind: 'user', id: 0, text: 'Lead the checkout redesign' }, { kind: 'notifications-paused', id: 1, turns: 10 }], { sessionId: lead.id }));

    expect(screen.getByRole('note').textContent).toBe('Lead notifications paused after 10 turns in a row without a message from you. Your next message resumes them.');
  });
});

describe("a Lead's conversation between the user's messages", () => {
  const cart: Session = { ...lead, id: 8, title: 'Cart', lead: undefined, leadId: lead.id };
  const payment: Session = { ...lead, id: 9, title: 'Payment', lead: undefined, leadId: lead.id };
  const finished = (session: Session) => [{ sessionId: session.id, title: session.title, kind: 'finished' as const }];
  const conversation = () => within(screen.getByRole('log', { name: 'Conversation' }));
  const filter = (name: RegExp) => screen.getByRole('button', { name });

  function showLead(items: TranscriptItem[]) {
    const main = renderApp(new FakeMain({ projects: [project], sessions: [lead, cart, payment], settings: DEFAULT_SETTINGS }));
    openSession(lead);
    act(() => main.publish('transcript', items, { sessionId: lead.id }));
    return main;
  }

  const started: TranscriptItem[] = [
    { kind: 'user', id: 0, text: 'Lead the checkout redesign' },
    { kind: 'agent', id: 1, text: 'I started the cart and the payment step.', streaming: false },
  ];

  it('folds the turns Lead notifications started into a quiet log of their notes, each turn in full one click away', () => {
    showLead([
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
    const main = showLead(items);

    expect(conversation().getByText('Which cart API should it keep?')).toBeTruthy();
    expect(conversation().getByText('The payment step failed: the model was overloaded.')).toBeTruthy();
    expect(conversation().getAllByText('Needs you')).toHaveLength(2);
    expect(filter(/^Needs you/).textContent).toBe('Needs you (2)');

    act(() => main.publish('transcript', [...items, { kind: 'user', id: 6, text: 'Keep the old one, and retry the payment step.' }], { sessionId: lead.id }));
    expect(filter(/^Needs you/).textContent).toBe('Needs you (0)');
  });

  it("treats a turn ended without a report as an update, its note the start of the Lead's message", () => {
    showLead([...started, { kind: 'user', id: 2, text: '', notifications: finished(cart) }, { kind: 'agent', id: 3, text: 'The cart is done.\n\nIt has tests too.', streaming: false }]);

    expect(conversation().getByRole('button', { name: /1 update/ }).textContent).toContain('The cart is done.');
    expect(conversation().queryByText('It has tests too.')).toBeNull();
  });

  it("filters the conversation to what needs the user, the open questions of its Sessions too, each shown in the conversation from a link", () => {
    const currency: QuestionItem = { kind: 'question', id: 3, message: 'Which currency?', fields: [{ key: 'q0', type: 'text', title: 'Currency', required: false }], state: 'asked' };
    showLead([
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
    showLead([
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
    showLead(started);
    fireEvent.click(filter(/^Needs you/));
    expect(conversation().getByText('Nothing needs you.')).toBeTruthy();
  });

  it("leaves a Session that is no Lead as it was: no filter, no quiet log", () => {
    const docs: Session = { ...lead, id: 11, title: 'Docs', lead: undefined };
    const main = renderApp(new FakeMain({ projects: [project], sessions: [docs], settings: DEFAULT_SETTINGS }));
    openSession(docs);
    act(() => main.publish('transcript', [{ kind: 'user', id: 0, text: 'Write the cart' }, { kind: 'agent', id: 1, text: 'Cart written.', streaming: false }], { sessionId: docs.id }));
    expect(screen.queryByRole('button', { name: /^Needs you/ })).toBeNull();
    expect(conversation().getByText('Cart written.')).toBeTruthy();
  });
});

describe("a Lead's Sessions' questions and Approval requests in the Lead's conversation", () => {
  const payment: Session = { ...lead, id: 9, title: 'Payment', lead: undefined, leadId: lead.id, waitingReason: 'question' };
  const address: Session = { ...lead, id: 10, title: 'Address', lead: undefined, leadId: lead.id, waitingReason: 'approval' };
  const currency: QuestionItem = { kind: 'question', id: 3, message: 'Which currency?', fields: [{ key: 'q0', type: 'select', title: 'Currency', required: false, options: [{ value: 'eur', label: 'Euros' }, { value: 'usd', label: 'Dollars' }] }], state: 'asked' };
  const name: QuestionItem = { kind: 'question', id: 5, message: 'What should the form be called?', fields: [{ key: 'q0', type: 'text', title: 'Name', required: false }], state: 'asked' };
  const hosts: ApprovalItem = { kind: 'approval', id: 4, title: '/etc/hosts', tool: 'write', detail: '/etc/hosts', category: 'writeElsewhere', state: 'asked' };
  const conversation = () => within(screen.getByRole('log', { name: 'Conversation' }));

  function showAsks(asks: Array<{ session: Session; ask: Ask }>) {
    const main = renderApp(new FakeMain({ projects: [project], sessions: [lead, payment, address], settings: DEFAULT_SETTINGS }));
    openSession(lead);
    act(() =>
      main.publish(
        'transcript',
        [{ kind: 'user', id: 0, text: 'Lead the checkout redesign' }, ...asks.map(({ session, ask }, at) => ({ kind: 'session-ask' as const, id: at + 1, sessionId: session.id, title: session.title, ask }))],
        { sessionId: lead.id },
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

  it("show a question as a card answered in place, its answer going to the Session's own, leaving the Lead's composer to the Lead", async () => {
    const main = showAsks([{ session: payment, ask: currency }]);

    const card = within(conversation().getByRole('group', { name: 'Question from Payment' }));
    expect(card.getByText('Which currency?')).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Prompt' }).getAttribute('aria-placeholder')).not.toMatch(/answer/i);
    await act(async () => {
      fireEvent.pointerDown(card.getByRole('radio', { name: 'Euros' }));
      fireEvent.click(card.getByRole('radio', { name: 'Euros' }));
    });
    expect(main.calls('sessions.answer')).toEqual([{ id: payment.id, itemId: currency.id, answer: { q0: 'eur' } }]);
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

describe("a Lead's Sessions in the sidebar", () => {
  const inbox = () => within(screen.getByRole('complementary', { name: 'Inbox' }));
  const mergeRequest = (number: number) => ({ number, url: `https://github.com/acme/billing-api/pull/${number}` });
  const task = (id: number, title: string, change: Partial<Session> = {}): Session => ({ ...lead, id, title, lead: undefined, leadId: lead.id, branch: `loom/task-${id}`, status: 'working', waitingReason: undefined, unread: false, createdAt: id, updatedAt: id, ...change });
  const titles = (list: HTMLElement) => within(list).getAllByRole('listitem').map((item) => item.getAttribute('aria-label'));
  const leadItem = () => inbox().getByRole('listitem', { name: lead.title });
  const nested = () => within(leadItem()).queryByRole('list', { name: `${lead.title}’s Sessions` });
  const pill = () => within(leadItem()).getByRole('button', { name: /its Sessions$/ });
  const inboxNumber = () => inbox().getByText(/^Inbox\d+$/).textContent?.trim();

  it('leave the Inbox and its sections for a collapsed list under their Lead, which says it is a Lead, counts their Merge requests and expands from a pill', () => {
    const sessions = [
      { ...lead, unread: true },
      task(8, 'Spec', { status: 'archived', mergeRequest: mergeRequest(40) }),
      task(9, 'Cart', { status: 'waiting', waitingReason: 'finished', unread: true, mergeRequest: mergeRequest(41) }),
      task(10, 'Payment'),
      task(11, 'Address', { status: 'waiting', waitingReason: 'question', mergeRequest: mergeRequest(43) }),
    ];
    renderApp(new FakeMain({ projects: [project], sessions, settings: DEFAULT_SETTINGS }));

    expect(titles(inbox().getByRole('list', { name: 'Inbox' }))).toEqual([lead.title]);
    for (const section of ['Working', 'Archived']) fireEvent.click(inbox().getByRole('button', { name: section }));
    expect(inbox().queryByRole('list', { name: 'Working' })?.children ?? []).toHaveLength(0);
    expect(inbox().queryByRole('list', { name: 'Archived' })?.children ?? []).toHaveLength(0);
    expect(within(leadItem()).getByText('Lead')).toBeTruthy();
    expect(within(leadItem()).getByTitle('Merge requests of its Sessions').textContent).toBe('3');
    expect(pill().getAttribute('aria-expanded')).toBe('false');
    expect(pill().textContent).toBe('4');
    expect(nested()).toBeNull();

    fireEvent.click(pill());

    expect(pill().getAttribute('aria-expanded')).toBe('true');
    expect(titles(nested()!)).toEqual(['Cart', 'Payment', 'Address', 'Spec']);
    const payment = within(within(nested()!).getByRole('listitem', { name: 'Payment' }));
    expect(payment.getByRole('img', { name: 'Working' })).toBeTruthy();
    expect(within(within(nested()!).getByRole('listitem', { name: 'Address' })).getByTitle('Merge request').textContent).toBe('#43');
    expect(within(within(nested()!).getByRole('listitem', { name: 'Spec' })).getByRole('img', { name: 'Archived' })).toBeTruthy();
    fireEvent.click(payment.getByRole('button', { name: 'Payment' }));
    expect(within(screen.getByRole('region', { name: 'Session header' })).getByText('Payment')).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Prompt' })).toBeTruthy();

    fireEvent.click(pill());

    expect(titles(nested()!)).toEqual(['Payment']);
    fireEvent.click(within(leadItem()).getByRole('button', { name: '+ 3 more Sessions' }));
    expect(titles(nested()!)).toEqual(['Cart', 'Payment', 'Address', 'Spec']);
  });

  it('surface one held on an Approval request under its Lead and in the Inbox until it is answered, then hide it again', () => {
    const payment = task(10, 'Payment', { status: 'waiting', waitingReason: 'approval', unread: true, updatedAt: 20 });
    const sessions = [lead, task(9, 'Cart'), payment, task(11, 'Address')];
    const main = renderApp(new FakeMain({ projects: [project], sessions, settings: DEFAULT_SETTINGS }));

    expect(titles(inbox().getByRole('list', { name: 'Inbox' }))).toEqual([lead.title, 'Payment']);
    expect(titles(nested()!)).toEqual(['Payment']);
    expect(within(nested()!).getByRole('img', { name: 'Needs approval' })).toBeTruthy();
    expect(within(leadItem()).getByRole('button', { name: '+ 2 more Sessions' })).toBeTruthy();

    const working = { ...lead, status: 'working' as const, waitingReason: undefined };
    act(() => main.publish('sessions', [working, task(9, 'Cart'), payment, task(11, 'Address')]));

    expect(titles(inbox().getByRole('list', { name: 'Inbox' }))).toEqual([lead.title, 'Payment']);
    expect(titles(nested()!)).toEqual(['Payment']);

    act(() => main.publish('sessions', [working, task(9, 'Cart'), { ...payment, status: 'working', waitingReason: undefined }, task(11, 'Address')]));

    expect(titles(inbox().getByRole('list', { name: 'Inbox' }))).toEqual([lead.title]);
    expect(nested()).toBeNull();
  });

  it('keep their Leads at the top of the Inbox, oldest first, where they stay while Working, out of the Working section', () => {
    const later: Session = { ...lead, id: 8, title: 'Search revamp', branch: 'loom/search-revamp', createdAt: 2, updatedAt: 3 };
    const other: Session = { ...lead, id: 20, title: 'Fix login', lead: undefined, branch: 'loom/fix-login', createdAt: 20, updatedAt: 40 };
    const busy: Session = { ...lead, id: 21, title: 'Refactor', lead: undefined, branch: 'loom/refactor', status: 'working', waitingReason: undefined, createdAt: 21, updatedAt: 6 };
    const main = renderApp(new FakeMain({ projects: [project], sessions: [{ ...lead, updatedAt: 2 }, later, other, busy], settings: DEFAULT_SETTINGS }));
    fireEvent.click(inbox().getByRole('button', { name: 'Working' }));
    expect(titles(inbox().getByRole('list', { name: 'Inbox' }))).toEqual([lead.title, 'Search revamp', 'Fix login']);

    act(() => main.publish('sessions', [{ ...lead, updatedAt: 2 }, { ...later, status: 'working', waitingReason: undefined, updatedAt: 50 }, other, busy]));

    expect(titles(inbox().getByRole('list', { name: 'Inbox' }))).toEqual([lead.title, 'Search revamp', 'Fix login']);
    expect(titles(inbox().getByRole('list', { name: 'Working' }))).toEqual(['Refactor']);

    act(() => main.publish('sessions', [{ ...lead, status: 'working', waitingReason: undefined, updatedAt: 60 }, { ...later, status: 'working', waitingReason: undefined, updatedAt: 50 }, other, busy]));

    expect(titles(inbox().getByRole('list', { name: 'Inbox' }))).toEqual([lead.title, 'Search revamp', 'Fix login']);
    expect(within(leadItem()).getByRole('img', { name: 'Working' })).toBeTruthy();
    expect(titles(inbox().getByRole('list', { name: 'Working' }))).toEqual(['Refactor']);
  });

  it('count their Lead once in the Inbox number, Working or Waiting, and nothing under it', () => {
    const working = { ...lead, status: 'working' as const, waitingReason: undefined };
    const pendingApproval = (id: number, title: string, unread: boolean) => task(id, title, { status: 'waiting', waitingReason: 'finished', unread, mergeRequest: mergeRequest(id), mergeRequestState: 'open' });
    const main = renderApp(new FakeMain({ projects: [project], sessions: [working, pendingApproval(9, 'Cart', true), pendingApproval(10, 'Payment', false)], settings: DEFAULT_SETTINGS }));
    fireEvent.click(pill());

    expect(titles(nested()!)).toEqual(['Cart', 'Payment']);
    expect(inboxNumber()).toBe('Inbox1');

    act(() => main.publish('sessions', [lead, task(9, 'Cart', { status: 'waiting', waitingReason: 'approval' }), task(10, 'Payment', { status: 'waiting', waitingReason: 'question' })]));

    expect(inboxNumber()).toBe('Inbox1');
  });

  it('count one held on an Approval request in the Inbox number while it is listed on its own, its Lead Snoozed', () => {
    const other: Session = { ...lead, id: 20, title: 'Fix login', lead: undefined, branch: 'loom/fix-login', createdAt: 20, updatedAt: 5 };
    const sessions = [{ ...lead, snoozedUntil: Date.now() + 3_600_000 }, task(10, 'Payment', { status: 'waiting', waitingReason: 'approval', updatedAt: 20 }), other];
    renderApp(new FakeMain({ projects: [project], sessions, settings: DEFAULT_SETTINGS }));

    expect(inboxNumber()).toBe('Inbox2');
    fireEvent.click(inbox().getByRole('button', { name: 'Collapse the Inbox' }));
    expect(inbox().getByRole('button', { name: 'Show the Inbox' }).getAttribute('aria-description')).toBe('2 in the Inbox');
  });

  it('keep a finished Lead whose own open Merge request Babysit watches in the Inbox, never Pending approval', () => {
    const withOpenMergeRequest: Session = { ...lead, mergeRequest: { number: 38, url: 'https://github.com/theholocoder/loom/pull/38' }, mergeRequestState: 'open' };
    renderApp(new FakeMain({ projects: [project], sessions: [withOpenMergeRequest], settings: DEFAULT_SETTINGS }));

    expect(titles(inbox().getByRole('list', { name: 'Inbox' }))).toEqual([lead.title]);
    expect(inbox().getByRole('button', { name: 'Pending approval' }).textContent).toContain('0');
  });

  it('step with j and count with Ctrl+1…9 only the Inbox entries, never the Sessions shown under a Lead', () => {
    const other: Session = { ...lead, id: 20, title: 'Fix login', lead: undefined, branch: 'loom/fix-login', createdAt: 20, updatedAt: 5 };
    const sessions = [{ ...lead, updatedAt: 30 }, task(9, 'Cart', { status: 'waiting', waitingReason: 'approval', updatedAt: 10 }), task(10, 'Payment', { status: 'waiting', waitingReason: 'approval', updatedAt: 20 }), other];
    renderApp(new FakeMain({ projects: [project], sessions, settings: DEFAULT_SETTINGS }));
    const current = () => inbox().queryAllByRole('button', { current: true }).map((b) => b.getAttribute('aria-label'));

    expect(titles(nested()!)).toEqual(['Cart', 'Payment']);
    const stepped = [1, 2, 3].map(() => {
      fireEvent.keyDown(document.body, { key: 'j' });
      return current();
    });
    expect(stepped).toEqual([['Checkout redesign'], ['Fix login'], ['Checkout redesign']]);

    fireEvent.keyDown(document.body, { key: '2', code: 'Digit2', ctrlKey: true });
    expect(current()).toEqual(['Fix login']);
  });

  it('step with j past one held on an Approval request listed on its own while its Lead is Snoozed', () => {
    const other: Session = { ...lead, id: 20, title: 'Fix login', lead: undefined, branch: 'loom/fix-login', createdAt: 20, updatedAt: 5 };
    const sessions = [{ ...lead, snoozedUntil: Date.now() + 3_600_000 }, task(10, 'Payment', { status: 'waiting', waitingReason: 'approval', updatedAt: 20 }), other];
    renderApp(new FakeMain({ projects: [project], sessions, settings: DEFAULT_SETTINGS }));
    const current = () => inbox().queryAllByRole('button', { current: true }).map((b) => b.getAttribute('aria-label'));
    expect(titles(inbox().getByRole('list', { name: 'Inbox' }))).toEqual(['Payment', 'Fix login']);

    fireEvent.keyDown(document.body, { key: 'j' });

    expect(current()).toEqual(['Fix login']);
  });

  it('keep one held on an Approval request but Snoozed out of the Inbox and hidden under its Lead', () => {
    const sessions = [lead, task(9, 'Cart'), task(10, 'Payment', { status: 'waiting', waitingReason: 'approval', snoozedUntil: Date.now() + 3_600_000 })];
    renderApp(new FakeMain({ projects: [project], sessions, settings: DEFAULT_SETTINGS }));

    expect(titles(inbox().getByRole('list', { name: 'Inbox' }))).toEqual([lead.title]);
    expect(nested()).toBeNull();
  });

  it('keep one under its Lead once it is archived, shown as archived and left out of the Archived section', () => {
    const main = renderApp(new FakeMain({ projects: [project], sessions: [lead, task(9, 'Cart'), task(10, 'Payment')], settings: DEFAULT_SETTINGS }));
    fireEvent.click(pill());

    act(() => main.publish('sessions', [lead, task(9, 'Cart'), task(10, 'Payment', { status: 'archived', updatedAt: 20 })]));

    expect(pill().textContent).toBe('2');
    expect(titles(nested()!)).toEqual(['Cart', 'Payment']);
    expect(within(within(nested()!).getByRole('listitem', { name: 'Payment' })).getByRole('img', { name: 'Archived' })).toBeTruthy();
    fireEvent.click(inbox().getByRole('button', { name: 'Archived' }));
    expect(inbox().queryByRole('list', { name: 'Archived' })?.children ?? []).toHaveLength(0);
  });

  it('show an archived one opened from search under its Lead', () => {
    const sessions = [lead, task(9, 'Cart'), task(10, 'Payment', { status: 'archived' })];
    renderApp(new FakeMain({ projects: [project], sessions, settings: DEFAULT_SETTINGS }));
    expect(pill().textContent).toBe('2');

    fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true });
    const search = screen.getByRole('combobox');
    fireEvent.change(search, { target: { value: 'Payment' } });
    fireEvent.keyDown(search, { key: 'Enter' });

    expect(within(screen.getByRole('region', { name: 'Session header' })).getByText('Payment')).toBeTruthy();
    expect(titles(nested()!)).toEqual(['Payment']);
  });
});

describe("a Lead's Sessions chip and Panel", () => {
  const mergeRequest = (number: number) => ({ number, url: `https://github.com/acme/billing-api/pull/${number}` });
  const task = (id: number, title: string, change: Partial<Session> = {}): Session => ({ ...lead, id, title, lead: undefined, leadId: lead.id, branch: `loom/task-${id}`, status: 'working', waitingReason: undefined, unread: false, createdAt: id, updatedAt: id, ...change });
  const glance = () => within(screen.getByRole('group', { name: 'Session at a glance' }));
  const sessions = [
    lead,
    task(8, 'Spec', { status: 'archived' }),
    task(9, 'Cart', { status: 'waiting', waitingReason: 'finished', mergeRequest: mergeRequest(41) }),
    task(10, 'Payment', { status: 'waiting', waitingReason: 'approval' }),
    task(11, 'Address'),
  ];

  it('shows on a Lead, a dot per Session then how many, and opens the Sessions Panel listing them with status, what each waits on, branch and Merge request', () => {
    renderApp(new FakeMain({ projects: [project], sessions, settings: DEFAULT_SETTINGS }));
    openSession(lead);
    const chip = glance().getByRole('button', { name: 'Show its Sessions: 4 Sessions' });
    expect(chip.textContent).toBe('4 Sessions');
    expect(chip.querySelectorAll('.dots > i')).toHaveLength(4);

    fireEvent.click(chip);

    const panel = within(screen.getByRole('tabpanel', { name: 'Sessions' }));
    const rows = panel.getAllByRole('listitem');
    expect(rows.map((row) => row.getAttribute('aria-label'))).toEqual(['Cart', 'Payment', 'Address', 'Spec']);
    expect(within(rows[3]!).getByText('Archived')).toBeTruthy();
    const cart = within(rows[0]!);
    expect(cart.getByRole('img', { name: 'Finished' })).toBeTruthy();
    expect(cart.getByText('loom/task-9')).toBeTruthy();
    expect(cart.getByTitle('Merge request').textContent).toBe('#41');
    expect(within(rows[1]!).getByText('Needs approval')).toBeTruthy();
    expect(within(rows[2]!).getByText('Working')).toBeTruthy();
    expect(panel.getByText('Running 1/4')).toBeTruthy();

    fireEvent.click(within(rows[1]!).getByRole('button', { name: 'Payment' }));

    expect(within(screen.getByRole('region', { name: 'Session header' })).getByText('Payment')).toBeTruthy();
  });

  it('is left off a Session that is no Lead', () => {
    const plain: Session = { ...lead, id: 20, title: 'Fix the login bug', lead: undefined };
    renderApp(new FakeMain({ projects: [project], sessions: [...sessions, plain], settings: DEFAULT_SETTINGS }));
    openSession(plain);

    expect(glance().queryByRole('button', { name: /Sessions/ })).toBeNull();
  });

  it("adds up the Lead's Sessions' tokens in the usage chip's detail", () => {
    const used = (tokens: number) => ({ usage: { tokens, reportedCost: 0, workingMs: 0 } });
    const withUsage = [{ ...lead, ...used(200_000) }, task(8, 'Spec', { status: 'archived', ...used(300_000) }), task(9, 'Cart', used(700_000)), task(10, 'Payment')];
    renderApp(new FakeMain({ projects: [project], sessions: withUsage, settings: DEFAULT_SETTINGS }));
    openSession(lead);

    fireEvent.click(glance().getByRole('button', { name: /^Context/ }));

    expect(screen.getByRole('dialog', { name: 'Usage' }).textContent).toContain('1.0M tokens by its Sessions · 1.2M in all');
  });
});

describe('archiving or deleting a Lead', () => {
  const task = (id: number, title: string, change: Partial<Session> = {}): Session => ({ ...lead, id, title, lead: undefined, leadId: lead.id, workingCopy: { kind: 'worktree', path: `/home/dev/loom/worktrees/billing-api/task-${id}` }, branch: `loom/task-${id}`, status: 'working', waitingReason: undefined, createdAt: id, updatedAt: id, ...change });
  const sessions = [lead, task(8, 'Spec', { status: 'archived' }), task(9, 'Cart'), task(10, 'Totals', { status: 'waiting', waitingReason: 'finished' })];
  const uncommitted = { uncommitted: true, unpushedCommits: 0, detached: false };
  const fromMenu = (item: string) => {
    openSession(lead);
    fireEvent.click(within(screen.getByRole('region', { name: 'Session header' })).getByRole('button', { name: 'More actions' }));
    fireEvent.click(within(screen.getByRole('menu', { name: 'Session actions' })).getByRole('menuitem', { name: item }));
  };
  const listed = (dialog: HTMLElement) => within(within(dialog).getByRole('list', { name: 'Its Sessions' })).getAllByRole('listitem').map((i) => i.textContent);

  it('asks first, listing its unarchived Sessions, and archives it with them once confirmed', async () => {
    const main = renderApp(new FakeMain({ projects: [project], sessions, settings: DEFAULT_SETTINGS }));

    fromMenu('Archive');

    const dialog = await screen.findByRole('alertdialog', { name: 'Archive “Checkout redesign” and its 2 Sessions?' });
    expect(listed(dialog)).toEqual(['Cart (Working, stopped first)', 'Totals']);
    expect(dialog.textContent).toContain('Reopening the Lead leaves them archived.');
    expect(main.calls('sessions.archive')).toEqual([]);

    fireEvent.click(within(dialog).getByRole('button', { name: 'Archive' }));

    await waitFor(() => expect(main.calls('sessions.archive')).toEqual([{ id: lead.id }]));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(await screen.findByText('Archived “Checkout redesign” and its 2 Sessions')).toBeTruthy();
  });

  it('archives a Lead with no unarchived Sessions without asking', async () => {
    const main = renderApp(new FakeMain({ projects: [project], sessions: [lead, task(8, 'Spec', { status: 'archived' })], settings: DEFAULT_SETTINGS }));

    fromMenu('Archive');

    await waitFor(() => expect(main.calls('sessions.archive')).toEqual([{ id: lead.id }]));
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
              : { archived: false, unsavedWork: { uncommitted: true, unpushedCommits: 2, detached: false }, heldBack: [{ sessionId: 9, title: 'Cart', unsavedWork: uncommitted }, { sessionId: lead.id, title: lead.title, unsavedWork: { uncommitted: false, unpushedCommits: 2, detached: false } }] },
        },
      ),
    );

    fromMenu('Archive');

    const dialog = await screen.findByRole('alertdialog', { name: 'Archive “Checkout redesign” and its 2 Sessions?' });
    const unsaved = () => within(within(dialog).getByRole('list', { name: 'Unsaved work' })).getAllByRole('listitem').map((i) => i.textContent);
    await waitFor(() => expect(unsaved()).toEqual(['Cart: uncommitted changes']));
    expect(within(dialog).queryByRole('button', { name: 'Archive' })).toBeNull();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Commit and archive' }));

    await waitFor(() => expect(main.calls('sessions.archive')).toEqual([{ id: lead.id, commitWork: true }]));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });

  it('shows what was held back when archiving found unsaved work it did not know of', async () => {
    const heldBack = [{ sessionId: 9, title: 'Cart', unsavedWork: uncommitted }, { sessionId: lead.id, title: lead.title, unsavedWork: { uncommitted: false, unpushedCommits: 2, detached: false } }];
    renderApp(new FakeMain({ projects: [project], sessions, settings: DEFAULT_SETTINGS }, { 'sessions.archive': () => ({ archived: false, unsavedWork: { uncommitted: true, unpushedCommits: 2, detached: false }, heldBack }) }));

    fromMenu('Archive');
    const dialog = await screen.findByRole('alertdialog', { name: 'Archive “Checkout redesign” and its 2 Sessions?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Archive' }));

    const held = await screen.findByRole('alertdialog', { name: 'Archive “Checkout redesign” and its 2 Sessions?' });
    await waitFor(() => expect(within(within(held).getByRole('list', { name: 'Unsaved work' })).getAllByRole('listitem').map((i) => i.textContent)).toEqual(['Cart: uncommitted changes', 'Checkout redesign: 2 unpushed commits']));
    expect(within(held).getByRole('button', { name: 'Discard and archive' })).toBeTruthy();
  });

  it('asks before deleting it, listing its unarchived Sessions and saying its archived ones go too', async () => {
    const main = renderApp(new FakeMain({ projects: [project], sessions, settings: DEFAULT_SETTINGS }));

    fromMenu('Delete…');

    const dialog = await screen.findByRole('alertdialog', { name: 'Delete “Checkout redesign” and its 3 Sessions?' });
    expect(listed(dialog)).toEqual(['Cart (Working, stopped first)', 'Totals']);
    expect(dialog.textContent).toContain('Its 1 archived Session is deleted too.');
    expect(dialog.textContent).toMatch(/can't be undone/);

    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(main.calls('sessions.delete')).toEqual([{ id: lead.id }]));
  });
});
