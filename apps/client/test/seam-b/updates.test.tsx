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
const restart = () => within(inbox()).queryByRole('button', { name: /Restart to update/ });

describe('an update downloaded', () => {
  it('offers "Restart to update" in the sidebar footer, naming the version, and restarts on click', () => {
    const main = renderApp();
    expect(restart()).toBeNull();

    act(() => main.publish('update', { state: 'ready', version: '1.2.0' }));
    const button = within(within(inbox()).getByRole('navigation')).getByRole('button', { name: /Restart to update/ });
    expect(button.title).toContain('1.2.0');
    fireEvent.click(button);
    expect(main.invoked.filter((i) => i.command === 'update.restart')).toHaveLength(1);
  });

  it('is offered in the collapsed Inbox too', () => {
    const main = renderApp();
    act(() => main.publish('update', { state: 'ready', version: '1.2.0' }));
    fireEvent.click(within(inbox()).getByRole('button', { name: 'Collapse the Inbox' }));
    fireEvent.click(restart()!);
    expect(main.invoked.filter((i) => i.command === 'update.restart')).toHaveLength(1);
  });
});

describe('an update installed', () => {
  const updated = () => within(inbox()).queryByRole('button', { name: 'Updated to 1.2.0' });
  const about = { version: '1.2.0', updated: true };

  it('is said in the sidebar footer until dismissed', async () => {
    renderApp({ about });
    expect(updated()).not.toBeNull();
    await act(async () => fireEvent.click(within(inbox()).getByRole('button', { name: 'Dismiss the update notice' })));
    expect(updated()).toBeNull();
  });

  it('opens its release notes, which dismisses it, from the collapsed Inbox too', async () => {
    const main = renderApp({ about });
    fireEvent.click(within(inbox()).getByRole('button', { name: 'Collapse the Inbox' }));
    await act(async () => fireEvent.click(updated()!));
    expect(main.invoked.find((i) => i.command === 'links.open')?.params).toEqual({ url: 'https://github.com/theholocoder/loom/releases/tag/v1.2.0' });
    expect(updated()).toBeNull();
  });

  it('gives way to a newer one downloaded', () => {
    const main = renderApp({ about });
    act(() => main.publish('update', { state: 'ready', version: '1.3.0' }));
    expect(updated()).toBeNull();
    expect(restart()).not.toBeNull();
  });

  it('stays when its release notes cannot be opened, saying why', async () => {
    const main = new FakeMain({ about }, { 'links.open': () => Promise.reject(new Error('no browser')) });
    render(
      <ApiProvider api={main}>
        <App />
      </ApiProvider>,
    );
    await act(async () => fireEvent.click(updated()!));
    expect(screen.getByRole('alert').textContent).toContain('no browser');
    expect(updated()).not.toBeNull();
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
