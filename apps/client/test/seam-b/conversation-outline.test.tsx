import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import { type Project, type Session, type TranscriptItem } from '../../src/shared/api';
import { replyPrompt } from '../../src/shared/quotes';
import { DEFAULT_SETTINGS } from '../../src/shared/settings';
import { openFromSidebar } from './sidebar';
import { FakeMain } from './fake-main';
import { fakeScrolling, recordScrollsIntoView, type FakeScrolling } from './scrolling';

let scrolled: Element[] = [];
beforeEach(() => {
  scrolled = recordScrollsIntoView();
});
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
const session: Session = {
  id: 7,
  projectId: 1,
  title: 'Fix the timeout',
  workingCopy: { kind: 'checkout', path: '/home/dev/billing-api' },
  agent: 'OpenCode',
  status: 'waiting',
  waitingReason: 'finished',
  unread: false,
  createdAt: 1,
  updatedAt: 1,
};

function conversationOf(turns: number): TranscriptItem[] {
  return Array.from({ length: turns }, (_, n): TranscriptItem[] => [
    { kind: 'user', id: 2 * n, text: `Question ${n}` },
    { kind: 'agent', id: 2 * n + 1, text: `Answer ${n}`, streaming: false },
  ]).flat();
}

function openSession(transcript: TranscriptItem[]) {
  const main = new FakeMain({ projects: [project], sessions: [session], settings: DEFAULT_SETTINGS });
  main.publish('transcript', transcript, { sessionId: session.id });
  render(
    <ApiProvider api={main}>
      <App />
    </ApiProvider>,
  );
  openFromSidebar(session.title);
  return main;
}

const toggleOutline = () => fireEvent.keyDown(document.body, { key: 'o', ctrlKey: true, shiftKey: true });
const outline = () => screen.getByRole('navigation', { name: 'Outline' });
const isZoomedOut = () => screen.queryByRole('navigation', { name: 'Outline' }) !== null;
const turnsListed = () => within(outline()).getAllByRole('button').map((row) => row.textContent);
const turn = (name: RegExp) => within(outline()).getByRole('button', { name });
const lastScrolledTo = () => scrolled.at(-1)?.getAttribute('data-item-id');

describe("the conversation's outline", () => {
  it('lists every turn of a long conversation, by its prompt and the first line of its answer', () => {
    openSession(conversationOf(25));
    toggleOutline();

    expect(turnsListed()).toHaveLength(25);
    expect(turnsListed()[0]).toContain('Question 0');
    expect(turnsListed()[0]).toContain('Answer 0');
  });

  it('reads prompts and answers as plain text', () => {
    openSession([
      { kind: 'user', id: 0, text: replyPrompt('Which one?', 'The **second** one\nplease') },
      { kind: 'agent', id: 1, text: 'Looking around', streaming: false },
      { kind: 'tool', id: 2, toolCallId: 'a', title: 'Read', status: 'completed' },
      { kind: 'agent', id: 3, text: '## Done\n\nIt works.', streaming: false },
      { kind: 'user', id: 4, text: '', attachments: [{ name: 'log.txt', mimeType: 'text/plain', size: 3, hash: 'h' }] },
    ]);
    toggleOutline();

    expect(turnsListed()[0]).toMatch(/^The second one.*Done/);
    expect(turnsListed()[0]).not.toContain('Looking around');
    expect(turnsListed()[1]).toContain('log.txt');
  });

  it('leaves out the turns that Nested session notifications started', () => {
    openSession([
      ...conversationOf(1),
      { kind: 'user', id: 10, text: '', notifications: [{ kind: 'finished', sessionId: 8, title: 'Child' }] },
      { kind: 'agent', id: 11, text: 'Noted', streaming: false },
    ]);
    toggleOutline();

    expect(turnsListed()).toHaveLength(1);
  });

  it('goes to the turn picked, one not shown yet included, and zooms back in', async () => {
    openSession(conversationOf(25));
    toggleOutline();
    fireEvent.click(turn(/Question 3/));

    await waitFor(() => expect(lastScrolledTo()).toBe('6'));
    expect(isZoomedOut()).toBe(false);
  });

  it('goes to the start of the conversation, showing all of it', async () => {
    openSession(conversationOf(25));
    toggleOutline();
    fireEvent.click(screen.getByRole('button', { name: 'Start of the conversation' }));

    const conversation = within(screen.getByRole('log', { name: 'Conversation' }));
    await waitFor(() => expect(conversation.getByText('Question 0')).toBeTruthy());
    expect(isZoomedOut()).toBe(false);
  });

  it('closes with its shortcut or Escape, giving the focus back to the conversation', () => {
    openSession(conversationOf(3));
    toggleOutline();
    expect(outline().contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(isZoomedOut()).toBe(false);
    expect(document.activeElement).toBe(screen.getByRole('log', { name: 'Conversation' }));

    toggleOutline();
    toggleOutline();
    expect(isZoomedOut()).toBe(false);
  });

  it('moves between turns with the arrow keys', () => {
    openSession(conversationOf(3));
    toggleOutline();
    fireEvent.keyDown(document.activeElement!, { key: 'Home' });
    expect(document.activeElement?.textContent).toContain('Question 0');
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(document.activeElement?.textContent).toContain('Question 1');
    fireEvent.keyDown(document.activeElement!, { key: 'End' });
    expect(document.activeElement?.textContent).toContain('Question 2');
  });
});

const TURN_HEIGHT = 200;
const VIEW_HEIGHT = 400;

function layOutTurns(turns: number): FakeScrolling {
  const offsetTop = vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) {
    const id = this.dataset.itemId;
    return id === undefined ? 0 : Math.floor(Number(id) / 2) * TURN_HEIGHT;
  });
  onTestFinished(() => offsetTop.mockRestore());
  return fakeScrolling({ scrollHeight: turns * TURN_HEIGHT, clientHeight: VIEW_HEIGHT });
}

describe('the handle of a turn', () => {
  const chat = () => screen.getByRole('log', { name: 'Conversation', hidden: true });
  const handle = () => screen.queryByRole('button', { name: /^(Zoom out of|Back to) the conversation$/ });
  const pointAt = (y: number) => fireEvent.mouseMove(chat(), { clientX: 100, clientY: y });
  const middleOfHandle = () => Number(/translateY\((-?[\d.]+)px\)/.exec(handle()!.style.transform)![1]) + 14;
  const drag = (from: number, to: number) => {
    fireEvent.mouseDown(handle()!, { button: 0, clientY: from });
    fireEvent.mouseMove(window, { clientY: to });
  };
  const drop = (y: number) => {
    fireEvent.mouseUp(window, { clientY: y });
    if (handle()) fireEvent.click(handle()!, { detail: 1 });
  };
  const target = () => outline().querySelector('[data-target]')?.textContent;

  function openAt(scrollTop: number, turns = 9) {
    const scrolling = layOutTurns(turns);
    openSession(conversationOf(turns));
    scrolling.scrollTo(chat(), scrollTop);
    return scrolling;
  }

  it('shows while a turn is pointed at, centred on it wherever the mouse is in it', () => {
    openAt(1000);
    expect(handle()).toBeNull();

    pointAt(10);
    expect(middleOfHandle()).toBe(100);
    pointAt(190);
    expect(middleOfHandle()).toBe(100);
    pointAt(210);
    expect(middleOfHandle()).toBe(300);
  });

  it('is centred on the part of the turn in view', () => {
    openAt(1100);
    pointAt(10);
    expect(middleOfHandle()).toBe(50);
  });

  it('zooms out while dragged, turn by turn from the one grabbed, and goes where it is dropped', async () => {
    openAt(1000);
    pointAt(210);
    drag(300, 300 - 3 * 22);
    expect(target()).toContain('Question 3');

    drop(300 - 3 * 22);
    await waitFor(() => expect(lastScrolledTo()).toBe('6'));
    expect(isZoomedOut()).toBe(false);
  });

  it('stays where it was when dropped back on the turn grabbed', () => {
    openAt(1000);
    pointAt(210);
    const before = scrolled.length;
    drag(300, 200);
    fireEvent.mouseMove(window, { clientY: 302 });
    drop(302);

    expect(isZoomedOut()).toBe(false);
    expect(scrolled).toHaveLength(before);
  });

  it('gives up the drag on Escape', () => {
    openAt(1000);
    pointAt(210);
    const before = scrolled.length;
    drag(300, 200);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    drop(200);

    expect(isZoomedOut()).toBe(false);
    expect(scrolled).toHaveLength(before);
  });

  it('keeps going back while held at the top edge', async () => {
    openAt(3 * TURN_HEIGHT);
    pointAt(10);
    drag(100, 5);
    await waitFor(() => expect(target()).toContain('Question 0'));
  });

  it('zooms out on a click, and goes to the start on a double-click', async () => {
    openAt(1000);
    pointAt(10);
    fireEvent.click(handle()!, { detail: 1 });
    expect(isZoomedOut()).toBe(true);
    fireEvent.click(handle()!, { detail: 2 });

    expect(isZoomedOut()).toBe(false);
    await waitFor(() => expect(chat().scrollTop).toBe(0));
  });

  it('stays on the turn it went to as the conversation grows', () => {
    const scrolling = openAt(1000);
    toggleOutline();
    fireEvent.click(turn(/Question 3/));
    scrolling.resize({ scrollHeight: 2000 });

    expect(chat().scrollTop).toBe(1000);
  });

  it('marks the turn being read, and the one it left', () => {
    const scrolling = openAt(1000);
    toggleOutline();
    expect(turn(/You are here/).textContent).toContain('Question 5');
    fireEvent.click(turn(/Question 3/));
    scrolling.scrollTo(chat(), 3 * TURN_HEIGHT);
    toggleOutline();

    expect(turn(/You are here/).textContent).toContain('Question 3');
    expect(turn(/You left here/).textContent).toContain('Question 5');
  });

  it('answers at once when the drag turns back after overshooting the start', () => {
    openAt(3 * TURN_HEIGHT);
    pointAt(310);
    drag(300, 300 - 10 * 22);
    expect(target()).toContain('Question 0');
    fireEvent.mouseMove(window, { clientY: 300 - 8 * 22 });

    expect(target()).toContain('Question 2');
  });

  it('goes away when a drag ends outside the conversation', () => {
    openAt(1000);
    pointAt(210);
    drag(300, 200);
    fireEvent.mouseLeave(chat().closest('.conversation')!);
    fireEvent.mouseUp(window, { clientY: -50 });

    expect(handle()).toBeNull();
  });

  it('keeps a turn near the end in place while the agent answers', () => {
    const scrolling = openAt(1400);
    toggleOutline();
    fireEvent.click(turn(/Question 7/));
    fireEvent.scroll(chat());
    scrolling.resize({ scrollHeight: 2400 });

    expect(chat().scrollTop).toBe(1400);
  });

  it('belongs to the last prompt when only turns that notifications started are shown', () => {
    layOutTurns(13);
    openSession([
      ...conversationOf(2),
      ...Array.from({ length: 11 }, (_, n): TranscriptItem[] => [
        { kind: 'user', id: 4 + 2 * n, text: '', notifications: [{ kind: 'finished', sessionId: 8, title: 'Child' }] },
        { kind: 'agent', id: 5 + 2 * n, text: 'Noted', streaming: false },
      ]).flat(),
    ]);
    pointAt(100);
    fireEvent.click(handle()!, { detail: 1 });

    expect(turn(/You are here/).textContent).toContain('Question 1');
  });

  it('opens around the turn being read, whatever was clicked before', () => {
    openAt(1000);
    pointAt(210);
    fireEvent.click(handle()!, { detail: 1 });
    drag(300, 260);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    toggleOutline();

    expect(document.activeElement?.textContent).toContain('Question 5');
  });
});
