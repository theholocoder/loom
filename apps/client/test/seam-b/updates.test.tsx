import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import { FakeMain } from './fake-main';
import { settingsPage } from './settings-page';

afterEach(cleanup);

function renderApp(initial: ConstructorParameters<typeof FakeMain>[0] = {}) {
  const main = new FakeMain(initial);
  render(
    <ApiProvider api={main}>
      <App />
    </ApiProvider>,
  );
  return main;
}

const inbox = () => screen.getByRole('complementary', { name: 'Inbox' });
const restart = () => within(within(inbox()).getByRole('navigation')).queryByRole('button', { name: 'Restart to update' });
const ready = { state: 'ready', version: '1.2.0' } as const;

describe('an update downloaded', () => {
  it('offers "Restart to update" just before the Dashboard, naming the version, and restarts on click', () => {
    const main = renderApp();
    expect(restart()).toBeNull();

    act(() => main.publish('update', ready));
    expect(restart()!.title).toContain('1.2.0');
    expect(restart()!.nextElementSibling).toBe(within(inbox()).getByRole('button', { name: 'Dashboard' }));
    fireEvent.click(restart()!);
    expect(main.calls('update.restart')).toHaveLength(1);
  });

  it('is offered in the collapsed Inbox too', () => {
    const main = renderApp();
    act(() => main.publish('update', ready));
    fireEvent.click(within(inbox()).getByRole('button', { name: 'Collapse the Inbox' }));
    fireEvent.click(restart()!);
    expect(main.calls('update.restart')).toHaveLength(1);
  });
});

describe('an update installed', () => {
  const about = { version: '1.2.0', updated: true };
  const updated = () => within(screen.getByRole('status')).queryByText('Loom was updated to 1.2.0.');
  const whatsNew = () => screen.getByRole('button', { name: 'What’s new' });

  it('is said once, in a toast', async () => {
    const main = renderApp({ about });
    await waitFor(() => expect(updated()).not.toBeNull());
    expect(main.calls('about.dismissUpdated')).toHaveLength(1);
    expect(within(inbox()).queryByText(/updated to/i)).toBeNull();
  });

  it('opens its release notes', async () => {
    const main = renderApp({ about });
    await act(async () => fireEvent.click(whatsNew()));
    expect(main.calls('links.open')).toEqual([{ url: 'https://github.com/theholocoder/loom/releases/tag/v1.2.0' }]);
    expect(updated()).toBeNull();
  });

  it.each([
    ['together', true],
    ['later', false],
  ])('and a notice of leftover worktrees that comes %s are both seen', async (_, together) => {
    const leftoverWorktrees = [{ projectId: 1, path: '/worktrees/old', branch: 'old' }];
    const main = renderApp(together ? { about, leftoverWorktrees } : { about });
    if (!together) act(() => main.publish('leftoverWorktrees', leftoverWorktrees));
    const seen: (string | null)[] = [];
    for (let i = 0; i < 2; i++) {
      seen.push(screen.getByRole('group', { name: 'What was done' }).textContent);
      await act(async () => fireEvent.click(within(screen.getByRole('status')).getByRole('button', { name: 'Dismiss' })));
    }
    expect(seen).toEqual(expect.arrayContaining([expect.stringContaining('Loom was updated to 1.2.0.'), expect.stringContaining('leftover worktree')]));
    expect(screen.queryByRole('group', { name: 'What was done' })).toBeNull();
  });

  it('says why its release notes cannot be opened', async () => {
    const main = new FakeMain({ about }, { 'links.open': () => Promise.reject(new Error('no browser')) });
    render(
      <ApiProvider api={main}>
        <App />
      </ApiProvider>,
    );
    await act(async () => fireEvent.click(whatsNew()));
    expect(screen.getByRole('alert').textContent).toContain('no browser');
  });

  it('is said by nothing when the version has not changed', () => {
    renderApp({ about: { version: '1.2.0', updated: false } });
    expect(updated()).toBeNull();
  });
});

it('Settings shows the version running', () => {
  renderApp();
  fireEvent.click(within(inbox()).getByRole('button', { name: 'Settings' }));
  expect(screen.getByRole('button', { name: 'Loom 1.1.0' })).toBeTruthy();
});

describe('"Get pre-releases" in Settings', () => {
  it('is off to begin with, and saves a change', async () => {
    const main = renderApp();
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    settingsPage('Updates');
    const box = screen.getByRole('checkbox', { name: 'Get pre-releases' }) as HTMLInputElement;
    expect(box.checked).toBe(false);

    fireEvent.click(box);
    await waitFor(() => expect(main.calls('settings.set')).toEqual([{ preReleases: true }]));
    await waitFor(() => expect(box.checked).toBe(true));
  });
});

it('Settings promises no updates in a Loom that does not update itself', () => {
  renderApp({ update: { state: 'off' } });
  fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
  settingsPage('Updates');
  expect(screen.getByText(/does not update itself/)).toBeTruthy();
  expect(screen.queryByRole('checkbox', { name: 'Get pre-releases' })).toBeNull();
  expect(restart()).toBeNull();
});
