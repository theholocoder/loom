import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import type { LoomApi, Project, QuestionField, Session, TranscriptItem } from '../../src/shared/api';
import { openFromSidebar } from './sidebar';
import { FakeMain } from './fake-main';
import { promptText, typeIn } from './prompt';

afterEach(cleanup);

const project: Project = {
  id: 1,
  name: 'billing-api',
  color: 'blue',
  defaultAgent: 'OpenCode',
  branchPrefix: 'loom',
  checkout: { environmentId: 'native', path: '/home/dev/billing-api' },
  forge: { state: 'available', checking: false, kind: 'github', repository: 'acme/billing-api' },
};
const asking: Session = {
  id: 7,
  projectId: 1,
  title: 'Add a button',
  workingCopy: { kind: 'checkout', path: '/home/dev/billing-api' },
  agent: 'OpenCode',
  status: 'waiting',
  waitingReason: 'question',
  unread: false,
  createdAt: 1,
  updatedAt: 1,
};

const fields: QuestionField[] = [
  { type: 'select', key: 'q0', title: 'Color', description: 'Which color should the button be?', required: false, options: [{ value: 'red', label: 'Red' }, { value: 'blue', label: 'Blue', description: 'Like the sky' }] },
  { type: 'text', key: 'q0_custom', title: 'Color (other)', description: 'Type your own answer', required: false },
  { type: 'multiselect', key: 'q1', title: 'Sizes', required: false, options: [{ value: 's', label: 'Small' }, { value: 'm', label: 'Medium' }, { value: 'l', label: 'Large' }] },
  { type: 'text', key: 'q1_custom', title: 'Sizes (other)', description: 'Add your own answer', required: false },
  { type: 'select', key: 'q2', title: 'Shipping', required: false, options: [{ value: 'std', label: 'Standard' }, { value: 'exp', label: 'Express' }] },
];
const questions: TranscriptItem = { kind: 'question', id: 1, message: 'A few questions', fields, state: 'asked' };

function openSession(items: TranscriptItem[], handlers: ConstructorParameters<typeof FakeMain>[1] = {}, session: Session = asking) {
  const main = new FakeMain({ projects: [project], sessions: [session] }, handlers);
  main.publish('transcript', [{ kind: 'user', id: 0, text: 'Add a button' }, ...items], { sessionId: 7 });
  const { container } = render(
    <ApiProvider api={main}>
      <App />
    </ApiProvider>,
  );
  openFromSidebar(session.title);
  const composer = () => within(container).getByRole('form', { name: 'Composer' });
  const panel = () => within(composer()).getByRole('group', { name: 'Question' });
  const prompt = () => within(composer()).getByRole('textbox', { name: 'Prompt' });
  const step = () => within(panel()).getByRole('heading').textContent;
  const key = (target: Element, key: string, init: KeyboardEventInit = {}) => act(async () => void fireEvent.keyDown(target, { key, code: /^[0-9]$/.test(key) ? `Digit${key}` : key, ...init }));
  const click = (name: string | RegExp) => act(async () => fireEvent.click(within(panel()).getByRole('button', { name })));
  const pick = (name: string | RegExp, role: 'radio' | 'checkbox' = 'radio') =>
    act(async () => {
      const input = within(panel()).getByRole(role, { name });
      fireEvent.pointerDown(input);
      fireEvent.click(input);
    });
  const choice = (name: string | RegExp, role: 'radio' | 'checkbox' = 'radio') => within(panel()).getByRole(role, { name }) as HTMLInputElement;
  const type = async (text: string) => {
    typeIn(prompt(), text);
    await act(async () => fireEvent.keyDown(prompt(), { key: 'Enter' }));
  };
  const answers = () => main.calls('sessions.answer');
  return { main, composer, panel, prompt, step, key, click, pick, choice, type, answers };
}

describe("the agent's questions", () => {
  it('asks its questions one by one, in order, in a panel on the composer', async () => {
    const { composer, panel, prompt, step, click, pick, answers } = openSession([questions]);
    expect(within(panel()).getByText('A few questions')).toBeTruthy();
    expect(within(panel()).getByText('1 of 3')).toBeTruthy();
    expect(step()).toBe('Which color should the button be?');
    expect(within(panel()).getAllByRole('radio').map((r) => r.getAttribute('aria-describedby') && document.getElementById(r.getAttribute('aria-describedby')!)?.textContent)).toEqual([null, 'Like the sky']);
    expect(prompt().getAttribute('aria-placeholder')).toBe('Type your own answer…');
    expect(within(panel()).getAllByRole('button').map((b) => b.textContent)).toEqual(['Dismiss', 'Next']);
    expect(within(screen.getByRole('log', { name: 'Conversation' })).queryByRole('group', { name: 'Question' })).toBeNull();
    expect(within(composer()).queryByRole('button', { name: 'Send' })).toBeNull();
    expect(within(composer()).queryByRole('button', { name: 'Attach' })).toBeNull();

    await pick('Blue');
    expect(step()).toBe('Which color should the button be?');
    await click('Next');
    expect(step()).toBe('Sizes');
    expect(within(panel()).getByText('2 of 3')).toBeTruthy();
    expect(within(panel()).getAllByRole('button').map((b) => b.textContent)).toEqual(['Dismiss', 'Back', 'Next']);
    await pick('Small', 'checkbox');
    await pick('Medium', 'checkbox');
    expect(step()).toBe('Sizes');
    await click('Next');
    expect(step()).toBe('Shipping');
    expect(prompt().getAttribute('aria-placeholder')).toBe('Answer the question above to go on.');
    expect(answers()).toEqual([]);

    await pick('Express');
    expect(answers()).toEqual([]);
    await click('Send 3 answers');
    expect(answers()).toEqual([{ id: 7, itemId: 1, answer: { q0: 'blue', q1: ['s', 'm'], q2: 'exp' } }]);
  });

  it("takes an answer of one's own from the composer, which goes on to the next question", async () => {
    const { step, type, pick, click, answers, prompt } = openSession([questions]);
    await type('Green');
    expect(promptText(prompt())).toBe('');
    expect(step()).toBe('Sizes');
    await pick('Large', 'checkbox');
    await type('XL');
    expect(step()).toBe('Shipping');
    await pick('Standard');
    await click('Send 3 answers');
    expect(answers()).toEqual([{ id: 7, itemId: 1, answer: { q0_custom: 'Green', q1: ['l'], q1_custom: 'XL', q2: 'std' } }]);
  });

  it('goes back to an earlier question to change its answer, keeping the others', async () => {
    const { panel, step, click, pick, choice, type, answers } = openSession([questions]);
    await type('Green');
    await pick('Medium', 'checkbox');
    await click('Next');
    expect(step()).toBe('Shipping');

    await click('Back');
    expect(step()).toBe('Sizes');
    expect(choice('Medium', 'checkbox').checked).toBe(true);
    await click('Back');
    expect(step()).toBe('Which color should the button be?');
    expect(within(panel()).getByText('Green')).toBeTruthy();
    await pick('Red');
    expect(within(panel()).queryByText('Green')).toBeNull();
    await click('Next');
    expect(step()).toBe('Sizes');
    await click('Next');
    await pick('Express');
    await click('Send 3 answers');
    expect(answers()).toEqual([{ id: 7, itemId: 1, answer: { q0: 'red', q1: ['m'], q2: 'exp' } }]);
  });

  it("steps through a plugin's dialog the same way, holding on until what it needs is given, or dismisses it", async () => {
    const form: TranscriptItem = {
      kind: 'question',
      id: 1,
      message: 'Deploy settings',
      state: 'asked',
      fields: [
        { type: 'multiselect', key: 'regions', title: 'Regions', required: true, options: [{ value: 'eu', label: 'Europe' }, { value: 'us', label: 'Americas' }] },
        { type: 'number', key: 'replicas', title: 'Replicas', required: false, integer: true },
        { type: 'text', key: 'notes', title: 'Release notes', description: 'What changed', required: false },
        { type: 'boolean', key: 'confirm', title: 'Run migrations?', required: true },
      ],
    };
    const { panel, step, click, pick, type, answers, prompt } = openSession([form]);
    const next = () => within(panel()).getByRole('button', { name: 'Next' }) as HTMLButtonElement;
    expect(next().disabled).toBe(true);
    await pick('Americas', 'checkbox');
    expect(next().disabled).toBe(false);
    await click('Next');

    expect(step()).toBe('Replicas (optional)');
    fireEvent.change(within(panel()).getByRole('spinbutton', { name: 'Replicas' }), { target: { value: '3' } });
    await click('Next');

    expect(step()).toBe('Release notes (optional)');
    expect(prompt().getAttribute('aria-placeholder')).toBe('What changed…');
    await type('Faster invoices');
    expect(step()).toBe('Run migrations?');
    await pick('Yes');
    await click('Send 4 answers');
    expect(answers()).toEqual([{ id: 7, itemId: 1, answer: { regions: ['us'], replicas: 3, notes: 'Faster invoices', confirm: true } }]);

    await click('Dismiss');
    expect(answers().at(-1)).toEqual({ id: 7, itemId: 1, answer: null });
  });

  it('shows why main refused an answer', async () => {
    const one: TranscriptItem = { kind: 'question', id: 1, message: 'Pick one', state: 'asked', fields: [fields[0]!, fields[1]!] };
    const { panel, pick, click } = openSession([one], {
      'sessions.answer': () => {
        throw new Error('The agent is no longer asking this question.');
      },
    });
    await pick('Red');
    await click('Answer');
    expect(within(panel()).getByRole('alert').textContent).toBe('The agent is no longer asking this question.');
  });

  it('keeps answered, dismissed and expired questions in the conversation, with nothing left to click', () => {
    openSession([
      { ...questions, state: 'answered', answer: { q0: 'blue', q1: ['s', 'm'] } },
      { ...questions, id: 2, message: '', state: 'dismissed' },
      { ...questions, id: 3, state: 'expired' },
    ], {}, { ...asking, waitingReason: 'finished' });
    const chat = screen.getByRole('log', { name: 'Conversation' });
    const cards = within(chat).getAllByRole('group', { name: 'Question' });
    expect(cards).toHaveLength(3);
    expect(within(cards[0]!).getByText('A few questions')).toBeTruthy();
    expect(within(cards[0]!).queryByText('question')).toBeNull();
    expect(within(cards[0]!).getByText('Answered')).toBeTruthy();
    expect(within(cards[0]!).getByText('Blue')).toBeTruthy();
    expect(within(cards[0]!).getByText('Small, Medium')).toBeTruthy();
    expect(within(cards[1]!).getByText('Dismissed')).toBeTruthy();
    expect(within(cards[2]!).getByText('No longer asked')).toBeTruthy();
    expect(within(cards[1]!).getByText('Which color should the button be?')).toBeTruthy();
    for (const card of cards) expect(within(card).queryAllByRole('button')).toEqual([]);
    expect(within(screen.getByRole('form', { name: 'Composer' })).queryByRole('group', { name: 'Question' })).toBeNull();
  });
});

describe("trusting a Project's local files", () => {
  it("asks with a card of its own, for the Project, and shows the Project's answer after", async () => {
    const trust: TranscriptItem = { kind: 'trust', id: 1, message: 'Trust the plugins in .opencode/?', state: 'asked' };
    const { main, prompt } = openSession([trust]);
    const card = () => within(screen.getByRole('log', { name: 'Conversation' })).getByRole('group', { name: 'Trust request' });
    const asked = card();
    expect(prompt().getAttribute('aria-placeholder')).toBe('Answer the question above to go on.');
    expect(within(asked).getByText('Trust the plugins in .opencode/?')).toBeTruthy();
    expect(within(asked).getByText(/billing-api/)).toBeTruthy();
    await act(async () => fireEvent.click(within(asked).getByRole('button', { name: "Don't trust" })));
    await act(async () => fireEvent.click(within(asked).getByRole('button', { name: 'Trust' })));
    expect(main.invoked.filter((i) => i.command === 'sessions.trust').map((i) => i.params)).toEqual([
      { id: 7, itemId: 1, trusted: false },
      { id: 7, itemId: 1, trusted: true },
    ]);

    act(() => main.publish('transcript', [{ kind: 'user', id: 0, text: 'Add a button' }, { ...trust, state: 'trusted' }], { sessionId: 7 }));
    expect(within(card()).getByText('Trusted')).toBeTruthy();
    expect(within(card()).queryByRole('button')).toBeNull();
  });

});

describe('choosing with the keyboard', () => {
  it('selects with the arrow keys without going on, and goes on with Next', async () => {
    const { step, click, choice, answers } = openSession([questions]);
    fireEvent.keyDown(choice('Blue'), { key: 'ArrowUp' });
    await act(async () => fireEvent.click(choice('Red')));
    expect(choice('Red').checked).toBe(true);
    expect(step()).toBe('Which color should the button be?');
    await click('Next');
    expect(step()).toBe('Sizes');
    expect(answers()).toEqual([]);
  });

  it('selects with the digit shown on a choice, wherever the focus is but in a text field, and confirms with Enter', async () => {
    const { panel, step, key, choice, prompt, answers } = openSession([questions]);
    expect([...panel().querySelectorAll('kbd')].map((digit) => digit.textContent)).toEqual(['1', '2']);
    await key(prompt(), '1');
    expect(choice('Red').checked).toBe(false);
    await key(document.body, '9');
    await key(document.body, '2', { ctrlKey: true });
    expect(choice('Blue').checked).toBe(false);
    await key(document.body, '2');
    expect(choice('Blue').checked).toBe(true);
    expect(document.activeElement).toBe(choice('Blue'));
    expect(step()).toBe('Which color should the button be?');
    await key(choice('Blue'), 'Enter');
    expect(step()).toBe('Sizes');

    await key(document.body, '&', { code: 'Digit1' });
    await key(document.body, '3');
    await key(document.body, '3');
    expect(choice('Small', 'checkbox').checked).toBe(true);
    expect(choice('Large', 'checkbox').checked).toBe(false);
    await key(choice('Small', 'checkbox'), 'Enter');
    await key(document.body, '2');
    expect(answers()).toEqual([]);
    await key(choice('Express'), 'Enter');
    expect(answers()).toEqual([{ id: 7, itemId: 1, answer: { q0: 'blue', q1: ['s'], q2: 'exp' } }]);
  });

  it('confirms nothing with an Enter held down, or on a question with no answer yet', async () => {
    const { panel, step, key, choice } = openSession([questions]);
    await key(panel(), 'Enter');
    await key(choice('Red'), 'Enter');
    await key(document.body, '1');
    await key(choice('Red'), 'Enter', { repeat: true });
    expect(step()).toBe('Which color should the button be?');
  });
});

describe('going on to the next question', () => {
  const chosen = (panel: HTMLElement) => within(panel).queryAllByRole('radio').concat(within(panel).queryAllByRole('checkbox')).filter((input) => (input as HTMLInputElement).checked);

  it("takes digits as choices again after an answer of one's own", async () => {
    const { panel, prompt, step, type, key, choice } = openSession([questions]);
    prompt().focus();
    await type('Green');
    expect(step()).toBe('Sizes');
    expect(document.activeElement).toBe(panel());
    await key(document.activeElement!, '2');
    expect(choice('Medium', 'checkbox').checked).toBe(true);
    expect(chosen(panel())).toHaveLength(1);
  });

  it('lets Enter confirm a choice made before, on going back to it', async () => {
    const { step, pick, click, key, choice } = openSession([questions]);
    await pick('Blue');
    await click('Next');
    await click('Back');
    expect(document.activeElement).toBe(choice('Blue'));
    await key(choice('Blue'), 'Enter');
    expect(step()).toBe('Sizes');
  });

  it('leaves an Enter held down on Next with nothing to press again', () => {
    const { panel } = openSession([questions]);
    const primary = panel().querySelector('button.primary')!;
    const held = (repeat: boolean) => fireEvent.keyDown(primary, { key: 'Enter', code: 'Enter', repeat });
    expect(held(false)).toBe(true);
    expect(held(true)).toBe(false);
  });

  it('confirms no default with a second Enter in a row', async () => {
    const { step, key, choice, answers } = openSession([{ ...questions, fields: [fields[0]!, { ...fields[4]!, default: 'std' } as QuestionField] }]);
    await key(document.body, '1');
    await key(choice('Red'), 'Enter');
    expect(step()).toBe('Shipping');
    await key(document.activeElement!, 'Enter');
    expect(answers()).toEqual([]);
  });

  it('goes on once with a double click on Next, sending nothing', async () => {
    const { panel, pick, answers } = openSession([{ ...questions, fields: [fields[0]!, fields[4]!] }]);
    await pick('Blue');
    const primary = () => panel().querySelector('button.primary')!;
    await act(async () => fireEvent.click(primary(), { detail: 1 }));
    await act(async () => fireEvent.click(primary(), { detail: 2 }));
    expect(primary().textContent).toBe('Send 1 answer');
    expect(answers()).toEqual([]);
    await act(async () => fireEvent.click(primary(), { detail: 1 }));
    expect(answers()).toHaveLength(1);
  });
});

describe('text left in the field', () => {
  const custom: QuestionField[] = [fields[0]!, fields[1]!];

  it('never answers the question gone back to, after an answer that did not fit held the step', async () => {
    const sizes: QuestionField[] = [{ ...fields[2]!, minItems: 2 } as QuestionField, fields[3]!];
    const { prompt, step, pick, click, type, choice } = openSession([{ ...questions, fields: [...custom, ...sizes] }]);
    await pick('Blue');
    await click('Next');
    await pick('Small', 'checkbox');
    await type('XL');
    expect(step()).toBe('Sizes');
    typeIn(prompt(), 'XXL');
    await click('Back');
    expect(choice('Blue').checked).toBe(true);
    expect(promptText(prompt())).toBe('');
  });

  it('never wins over a choice picked after main refused an answer', async () => {
    const refuse = { 'sessions.answer': () => { throw new Error('Not now.'); } };
    const { prompt, pick, click, type, answers } = openSession([{ ...questions, fields: custom }], refuse);
    await type('Green');
    typeIn(prompt(), 'Gre');
    await pick('Blue');
    expect(promptText(prompt())).toBe('');
    await click('Answer');
    expect(answers().at(-1)).toEqual({ id: 7, itemId: 1, answer: { q0: 'blue' } });
  });

  it('is kept when it was typed while main was refusing an answer', async () => {
    let refuse!: (error: Error) => void;
    const { prompt, type } = openSession([{ ...questions, fields: custom }], { 'sessions.answer': () => new Promise<void>((_, reject) => (refuse = reject)) });
    await type('Green');
    typeIn(prompt(), 'Greener');
    await act(async () => refuse(new Error('Not now.')));
    expect(promptText(prompt())).toBe('Greener');
  });
});

describe('choosing with the pointer', () => {
  it('only selects, on the last question too: one click never sends the answer', async () => {
    const one: TranscriptItem = { ...questions, message: 'Which color should the button be?', fields: [fields[0]!, fields[1]!] };
    const { panel, pick, click, choice, answers } = openSession([one]);
    await pick('Red');
    await pick('Blue');
    await pick('Blue');
    expect(choice('Blue').checked).toBe(true);
    expect(within(panel()).queryByText('1 of 1')).toBeNull();
    expect(answers()).toEqual([]);
    await click('Answer');
    expect(answers()).toEqual([{ id: 7, itemId: 1, answer: { q0: 'blue' } }]);
  });

  it('selects anywhere on the row of a choice, its description too', async () => {
    const { panel, step, choice } = openSession([questions]);
    await act(async () => fireEvent.click(within(panel()).getByText('Like the sky')));
    expect(choice('Blue').checked).toBe(true);
    expect(step()).toBe('Which color should the button be?');
  });
});

describe('two questions at once', () => {
  it('dismisses one with a double click on Dismiss', async () => {
    const { panel, answers } = openSession([questions]);
    const dismiss = within(panel()).getByRole('button', { name: 'Dismiss' });
    await act(async () => fireEvent.click(dismiss, { detail: 1 }));
    await act(async () => fireEvent.click(dismiss, { detail: 2 }));
    expect(answers()).toEqual([{ id: 7, itemId: 1, answer: null }]);
  });

  it("keep one's refusal off the other", async () => {
    let refuse!: (error: Error) => void;
    const first: TranscriptItem = { ...questions, fields: [fields[0]!] };
    const second: TranscriptItem = { ...questions, id: 2, message: 'Which size?', fields: [fields[2]!] };
    const { main, panel, step, pick, click } = openSession([first, second], { 'sessions.answer': () => new Promise<void>((_, reject) => (refuse = reject)) });
    await pick('Red');
    await click('Answer');
    act(() => main.publish('transcript', [{ kind: 'user', id: 0, text: 'Add a button' }, { ...first, state: 'expired' }, second], { sessionId: 7 }));
    await act(async () => refuse(new Error('The agent is no longer asking this question.')));
    expect(step()).toBe('Which size?');
    expect(within(panel()).queryByRole('alert')).toBeNull();
  });
});

describe('Attachments of a message being written', () => {
  it('wait for the question to be answered in the field', async () => {
    const notes: TranscriptItem = { ...questions, fields: [fields[1]!] };
    const { main, composer, type } = openSession([], {}, { ...asking, waitingReason: 'finished' });
    fireEvent.change(composer().querySelector('input[type="file"]')!, { target: { files: [new File(['x'], 'crash.log')] } });
    const publish = (state: 'asked' | 'answered', waitingReason: Session['waitingReason']) =>
      act(() => {
        main.publish('transcript', [{ kind: 'user', id: 0, text: 'Add a button' }, { ...notes, state }], { sessionId: 7 });
        main.publish('sessions', [{ ...asking, waitingReason }]);
      });
    publish('asked', 'question');
    await type('Green');
    expect(main.calls('sessions.answer')).toHaveLength(1);
    publish('answered', 'finished');
    expect(within(composer()).getByRole('list', { name: 'Attachments' }).textContent).toContain('crash.log');
  });
});

describe('the recap of the last question', () => {
  it('lists the earlier answers, each going back to its question, and counts those it sends', async () => {
    const { panel, prompt, step, click, pick, type } = openSession([questions]);
    await type('Green');
    expect(within(panel()).queryByRole('group', { name: 'Your earlier answers' })).toBeNull();
    await pick('Small', 'checkbox');
    await type('XL');
    const recap = within(panel()).getByRole('group', { name: 'Your earlier answers' });
    expect(recap.textContent).toBe('Color: GreenSizes: Small, XL');
    expect(within(panel()).getByRole('button', { name: 'Send 2 answers' })).toBeTruthy();

    await pick('Express');
    await click('Back');
    typeIn(prompt(), 'XXL');
    await click('Back');
    await click('Next');
    expect(within(panel()).getByText('XXL')).toBeTruthy();
    await click('Next');
    await click('Change Color: Green');
    expect(step()).toBe('Which color should the button be?');
    await click('Remove your answer');
    await click('Next');
    await click('Next');
    expect(within(panel()).getByRole('group', { name: 'Your earlier answers' }).textContent).toBe('Sizes: Small, XXL');
    expect(within(panel()).getByRole('button', { name: 'Send 2 answers' })).toBeTruthy();
  });
});

describe('opening another Session while a question waits', () => {
  const other: Session = { ...asking, id: 8, title: 'Write docs', waitingReason: 'finished' };
  const settle = (main: FakeMain, change: Partial<Extract<TranscriptItem, { kind: 'question' }>>) =>
    act(() => main.publish('transcript', [{ kind: 'user', id: 0, text: 'Add a button' }, { ...questions, ...change } as TranscriptItem], { sessionId: 7 }));
  const visitOther = () => {
    openFromSidebar(other.title);
    openFromSidebar(asking.title);
  };
  const open = () => {
    const opened = openSession([questions]);
    act(() => opened.main.publish('sessions', [asking, other]));
    return opened;
  };

  it('keeps the question reached, the answers given and what is typed', async () => {
    const { step, pick, click, choice, prompt, answers } = open();
    await pick('Blue');
    await click('Next');
    await pick('Medium', 'checkbox');
    typeIn(prompt(), 'XL');
    openFromSidebar(other.title);
    expect(screen.queryByRole('group', { name: 'Question' })).toBeNull();
    openFromSidebar(asking.title);
    expect(step()).toBe('Sizes');
    expect(choice('Medium', 'checkbox').checked).toBe(true);
    expect(promptText(prompt())).toBe('XL');
    await click('Back');
    expect(choice('Blue').checked).toBe(true);
    await click('Next');
    await click('Next');
    visitOther();
    await pick('Express');
    visitOther();
    await click('Send 3 answers');
    expect(answers()).toEqual([{ id: 7, itemId: 1, answer: { q0: 'blue', q1: ['m'], q1_custom: 'XL', q2: 'exp' } }]);
  });

  const openSlowly = () => {
    const main = new FakeMain({ projects: [project], sessions: [asking, other] });
    main.publish('transcript', [{ kind: 'user', id: 0, text: 'Add a button' }, questions], { sessionId: 7 });
    const loading: Array<() => void> = [];
    const load = () => act(() => loading.splice(0).forEach((deliver) => deliver()));
    const answeringLater: LoomApi = {
      pathOf: main.pathOf,
      invoke: main.invoke.bind(main),
      subscribe: (topic, listener, ...params) => main.subscribe(topic, topic === 'transcript' ? (value) => void loading.push(() => listener(value)) : listener, ...params),
    };
    render(
      <ApiProvider api={answeringLater}>
        <App />
      </ApiProvider>,
    );
    const visit = (title: string) => act(async () => openFromSidebar(title));
    const prompt = () => screen.getByRole('textbox', { name: 'Prompt' });
    return { main, load, visit, prompt };
  };

  it('keeps what is typed while the conversation is still loading', async () => {
    const { main, load, visit, prompt } = openSlowly();
    await visit(asking.title);
    load();
    typeIn(prompt(), 'Green');
    await visit(other.title);
    await visit(asking.title);
    expect(screen.queryByRole('group', { name: 'Question' })).toBeNull();
    await act(async () => void fireEvent.keyDown(prompt(), { key: 'Enter' }));
    load();
    expect(screen.getByRole('group', { name: 'Question' })).toBeTruthy();
    expect(main.calls('sessions.send')).toEqual([]);
    expect(promptText(prompt())).toBe('Green');
  });

  it('gives a question that comes later no part of the message being written', () => {
    const main = new FakeMain({ projects: [project], sessions: [{ ...asking, waitingReason: 'finished' }, other] });
    render(
      <ApiProvider api={main}>
        <App />
      </ApiProvider>,
    );
    const prompt = () => screen.getByRole('textbox', { name: 'Prompt' });
    openFromSidebar(asking.title);
    typeIn(prompt(), 'Now');
    visitOther();
    typeIn(prompt(), 'Now add tests');
    act(() => main.publish('sessions', [asking, other]));
    settle(main, { state: 'asked' });
    expect(promptText(prompt())).toBe('');
  });

  it.each(['', 'Now'])('never takes text typed while the conversation loads, over the Draft "%s", as the answer to a question not seen yet', async (kept) => {
    const { main, load, visit, prompt } = openSlowly();
    act(() => main.publish('sessions', [{ ...asking, waitingReason: 'finished' }, other]));
    settle(main, { state: 'expired' });
    await visit(asking.title);
    load();
    typeIn(prompt(), kept);
    await visit(other.title);
    settle(main, { state: 'asked' });
    act(() => main.publish('sessions', [asking, other]));
    await visit(asking.title);
    typeIn(prompt(), `${kept} also add tests`);
    load();
    expect(promptText(prompt())).toBe('');
  });

  it("shows only the answer of one's own when it was typed over a choice while the conversation loads", async () => {
    const { load, visit, prompt } = openSlowly();
    await visit(asking.title);
    load();
    fireEvent.click(screen.getByRole('radio', { name: 'Blue' }));
    await visit(other.title);
    await visit(asking.title);
    typeIn(prompt(), 'Green');
    load();
    expect(promptText(prompt())).toBe('Green');
    expect((screen.getByRole('radio', { name: 'Blue' }) as HTMLInputElement).checked).toBe(false);
  });

  it('never sends an answer half typed to a question settled meanwhile, while the conversation loads', async () => {
    const { main, load, visit, prompt } = openSlowly();
    await visit(asking.title);
    load();
    typeIn(prompt(), 'Gre');
    await visit(other.title);
    settle(main, { state: 'expired' });
    act(() => main.publish('sessions', [{ ...asking, waitingReason: 'finished' }, other]));
    await visit(asking.title);
    await act(async () => void fireEvent.keyDown(prompt(), { key: 'Enter' }));
    expect(main.calls('sessions.send')).toEqual([]);
    expect(prompt().getAttribute('aria-disabled')).toBeNull();
    typeIn(prompt(), 'GreNow add tests');
    load();
    expect(promptText(prompt())).toBe('Now add tests');
  });

  it.each(['answered', 'dismissed', 'expired'] as const)('marks no Draft for an answer half typed, nor sends it as a message, once the question is %s', async (state) => {
    const { main, prompt } = open();
    typeIn(prompt(), 'Gre');
    openFromSidebar(other.title);
    const marks = () => screen.queryAllByRole('img', { name: 'Draft' });
    expect(marks()).toEqual([]);
    settle(main, { state });
    act(() => main.publish('sessions', [{ ...asking, waitingReason: 'finished' }, other]));
    expect(marks()).toEqual([]);
    openFromSidebar(asking.title);
    expect(promptText(prompt())).toBe('');
  });

  it.each(['answered', 'dismissed', 'expired'] as const)('leaves nothing behind once the question is %s', async (state) => {
    const { main, step, pick, click, choice } = open();
    await pick('Blue');
    await click('Next');
    openFromSidebar(other.title);
    settle(main, { state });
    openFromSidebar(asking.title);
    expect(within(screen.getByRole('form', { name: 'Composer' })).queryByRole('group', { name: 'Question' })).toBeNull();
    settle(main, { state: 'asked' });
    expect(step()).toBe('Which color should the button be?');
    expect(choice('Blue').checked).toBe(false);
  });
});

describe('answering step by step', () => {
  const form: Extract<TranscriptItem, { kind: 'question' }> = {
    kind: 'question',
    id: 1,
    message: 'Deploy settings',
    state: 'asked',
    fields: [
      { type: 'number', key: 'replicas', title: 'Replicas', required: false, integer: true, minimum: 1, maximum: 5 },
      { type: 'multiselect', key: 'regions', title: 'Regions', required: false, maxItems: 1, options: [{ value: 'eu', label: 'Europe' }, { value: 'us', label: 'Americas' }] },
      { type: 'text', key: 'regions_custom', title: 'Regions (other)', required: false, maxLength: 5 },
      { type: 'text', key: 'notes', title: 'Release notes', required: false },
    ],
  };

  it("holds each question until its answer fits, saying why, before going on", async () => {
    const { panel, step, click, pick, type } = openSession([form]);
    const next = () => within(panel()).getByRole('button', { name: 'Next' }) as HTMLButtonElement;
    fireEvent.change(within(panel()).getByRole('spinbutton', { name: 'Replicas' }), { target: { value: '9' } });
    expect(next().disabled).toBe(true);
    expect(within(panel()).getByRole('status').textContent).toBe('"Replicas" must be at most 5.');
    fireEvent.change(within(panel()).getByRole('spinbutton', { name: 'Replicas' }), { target: { value: '2.5' } });
    expect(within(panel()).getByRole('status').textContent).toBe('"Replicas" can\'t be 2.5.');
    fireEvent.change(within(panel()).getByRole('spinbutton', { name: 'Replicas' }), { target: { value: '2' } });
    expect(within(panel()).queryByRole('status')).toBeNull();
    await click('Next');

    expect(step()).toBe('Regions');
    await pick('Europe', 'checkbox');
    await pick('Americas', 'checkbox');
    expect(within(panel()).getByRole('status').textContent).toBe('"Regions" takes at most 1 choices.');
    await pick('Americas', 'checkbox');
    await type('Antarctica');
    expect(step()).toBe('Regions');
    expect(within(panel()).getByRole('alert').textContent).toBe('"Regions (other)" takes at most 5 characters.');
    expect(promptText(screen.getByRole('textbox', { name: 'Prompt' }))).toBe('Antarctica');

    await pick('Americas', 'checkbox');
    await type('Asia');
    expect(step()).toBe('Regions');
    expect(within(panel()).getByRole('status').textContent).toBe('"Regions" takes at most 1 choices.');
    expect(within(panel()).getByText('Asia')).toBeTruthy();
  });

  it("drops the error once the user moves on, and lets an answer of one's own be removed", async () => {
    const { panel, step, click, type, answers } = openSession([form], {
      'sessions.answer': () => {
        throw new Error('The agent is no longer asking this question.');
      },
    });
    await click('Next');
    await type('Asia');
    expect(step()).toBe('Release notes (optional)');
    await type('Fast');
    expect(within(panel()).getByRole('alert')).toBeTruthy();

    await click('Back');
    expect(within(panel()).queryByRole('alert')).toBeNull();
    expect(step()).toBe('Regions');
    expect(within(panel()).getByText('Asia')).toBeTruthy();
    await click('Remove your answer');
    expect(within(panel()).queryByText('Asia')).toBeNull();
    await click('Next');
    await click('Send 1 answer');
    expect(answers().at(-1)).toEqual({ id: 7, itemId: 1, answer: { notes: 'Fast' } });
  });

  it("takes what is typed in the composer as the answer when the panel's Next or Send is clicked", async () => {
    const { prompt, step, click, pick, answers } = openSession([questions]);
    typeIn(prompt(), 'Green');
    await click('Next');
    expect(step()).toBe('Sizes');
    expect(promptText(prompt())).toBe('');
    await pick('Small', 'checkbox');
    await click('Next');
    await pick('Express');
    await click('Send 3 answers');
    expect(answers()).toEqual([{ id: 7, itemId: 1, answer: { q0_custom: 'Green', q1: ['s'], q2: 'exp' } }]);

    const notes: TranscriptItem = { kind: 'question', id: 2, message: 'Release', state: 'asked', fields: [{ type: 'select', key: 'db', title: 'Database', required: true, options: [{ value: 'pg', label: 'postgres' }] }, { type: 'text', key: 'notes', title: 'Notes', required: false }] };
    cleanup();
    const second = openSession([notes]);
    await second.pick('postgres');
    await second.click('Next');
    typeIn(second.prompt(), 'Use the replica');
    await second.click('Send 2 answers');
    expect(second.answers()).toEqual([{ id: 7, itemId: 2, answer: { db: 'pg', notes: 'Use the replica' } }]);
  });

  it('keeps what is typed once the last answer is sent, as the next message', async () => {
    const notes: TranscriptItem = { kind: 'question', id: 1, message: 'Release', state: 'asked', fields: [{ type: 'text', key: 'notes', title: 'Release notes', required: false }] };
    let answered!: () => void;
    const { main, prompt, type } = openSession([notes], { 'sessions.answer': () => new Promise<void>((resolve) => (answered = resolve)) });

    await type('Fast');
    expect(promptText(prompt())).toBe('');
    typeIn(prompt(), 'Then tag the release');
    await act(async () => {
      main.publish('transcript', [{ kind: 'user', id: 0, text: 'Add a button' }, { ...notes, state: 'answered', answer: { notes: 'Fast' } }], { sessionId: 7 });
      main.publish('sessions', [{ ...asking, status: 'working', waitingReason: undefined }]);
      answered();
    });

    expect(promptText(prompt())).toBe('Then tag the release');
  });

  it("lets the last of a choice and an answer of one's own win, showing only that one", async () => {
    const { prompt, pick, choice, step, click, panel } = openSession([questions]);
    typeIn(prompt(), 'Gre');
    await pick('Blue');
    expect(promptText(prompt())).toBe('');
    typeIn(prompt(), 'Green');
    expect(choice('Blue').checked).toBe(false);
    await click('Next');
    expect(step()).toBe('Sizes');
    expect(promptText(prompt())).toBe('');
    await click('Back');
    expect(within(panel()).getByText('Green')).toBeTruthy();
  });

  it('puts the field of a free-text question between its label and its buttons', async () => {
    const { panel, prompt, step, click } = openSession([{ ...form, fields: [form.fields[3]!, form.fields[0]!] }]);
    expect(step()).toBe('Deploy settings');
    expect(within(panel()).getByText('Release notes (optional)')).toBeTruthy();
    expect(within(panel()).queryByText('Type your answer below.')).toBeNull();
    const after = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(after(within(panel()).getByText('Release notes (optional)'), prompt())).toBe(true);
    expect(after(prompt(), within(panel()).getByRole('button', { name: 'Dismiss' }))).toBe(true);
    await click('Next');
    await click('Back');
    expect(document.activeElement).toBe(prompt());
  });
});
