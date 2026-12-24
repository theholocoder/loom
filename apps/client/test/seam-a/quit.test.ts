import { describe, expect, it } from 'vitest';
import { guardQuit, quitQuestion } from '../../src/main/quit';

describe('quitting', () => {
  it('asks nothing when no Session is Working', () => {
    expect(quitQuestion([{ status: 'waiting' }, { status: 'archived' }])).toBeNull();
  });

  it('counts the Working Sessions in its question', () => {
    expect(quitQuestion([{ status: 'working' }, { status: 'waiting' }])).toBe('1 Session is working: quit and stop it?');
    expect(quitQuestion([{ status: 'working' }, { status: 'working' }, { status: 'waiting' }])).toBe('2 Sessions are working: quit and stop them?');
  });

  it('counts a Session Waiting on something else while a User command runs in it', () => {
    expect(quitQuestion([{ status: 'waiting', runningUserCommands: 1 }])).toBe('1 Session is working: quit and stop it?');
  });

  it('counts the clones this Loom still leads, whose first prompt it would lose', () => {
    expect(quitQuestion([], [{ state: 'cloning' }, { state: 'failed' }, { state: 'started' }])).toBe("1 clone isn't finished: quit and lose its first prompt?");
    expect(quitQuestion([], [{ state: 'copying' }, { state: 'starting' }])).toBe("2 clones aren't finished: quit and lose their first prompts?");
    expect(quitQuestion([{ status: 'working' }], [{ state: 'cloning' }])).toBe("1 Session is working and 1 clone isn't finished: quit and stop them?");
    expect(quitQuestion([], [{ state: 'failed' }])).toBeNull();
  });

  function closing(answer: () => Promise<boolean>, question: string | null = '1 Session is working: quit and stop it?') {
    const asked: string[] = [];
    let quits = 0;
    const onClose = guardQuit({
      question: () => question,
      confirm: (message) => (asked.push(message), answer()),
      quit: () => quits++,
    });
    const close = () => {
      let prevented = false;
      onClose({ preventDefault: () => (prevented = true) });
      return prevented;
    };
    return { close, asked, quits: () => quits };
  }

  it('lets the window close without asking when no Session is Working', () => {
    const window = closing(() => Promise.resolve(true), null);
    expect(window.close()).toBe(false);
    expect(window.asked).toEqual([]);
  });

  it('keeps the window open and quits once the user confirms', async () => {
    const window = closing(() => Promise.resolve(true));
    expect(window.close()).toBe(true);
    await Promise.resolve();
    expect(window.quits()).toBe(1);
    expect(window.close()).toBe(false);
  });

  it('keeps the window open when the user cancels, and asks again on the next close', async () => {
    const window = closing(() => Promise.resolve(false));
    expect(window.close()).toBe(true);
    await Promise.resolve();
    expect(window.quits()).toBe(0);
    expect(window.close()).toBe(true);
    expect(window.asked).toHaveLength(2);
  });

  it('closes at once when Loom is agreed to restart while the question is still open', () => {
    let question: string | null = '1 Session is working: quit and stop it?';
    const onClose = guardQuit({ question: () => question, confirm: () => new Promise<boolean>(() => {}), quit: () => {} });
    const prevented: boolean[] = [];
    const close = () => onClose({ preventDefault: () => prevented.push(true) });
    close();
    question = null;
    close();
    expect(prevented).toEqual([true]);
  });

  it('asks once when the window is closed again while it is asking', () => {
    const window = closing(() => new Promise<boolean>(() => {}));
    expect(window.close()).toBe(true);
    expect(window.close()).toBe(true);
    expect(window.asked).toHaveLength(1);
  });
});
