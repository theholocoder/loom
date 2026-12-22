import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import type { EnvironmentStatus } from '../../src/shared/api';
import { FakeMain } from './fake-main';
import { settingsPage } from './settings-page';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const native: EnvironmentStatus = {
  id: 'native',
  label: 'Native',
  state: 'connected',
  bridge: { protocolVersion: 3, version: '0.1.0', os: 'linux', arch: 'amd64', home: '/home/dev' },
  lastSeenAt: 1,
  agents: [{ name: 'OpenCode', state: 'ready', checking: false, version: '2.2.0' }],
};

function openSettings(main = new FakeMain({ environments: [native] })): FakeMain {
  render(
    <ApiProvider api={main}>
      <App />
    </ApiProvider>,
  );
  fireEvent.click(within(screen.getByRole('region', { name: 'Welcome' })).getByRole('button', { name: 'Open Settings' }));
  return main;
}

const nav = () => screen.getByRole('navigation', { name: 'Settings sections' });
const currentPage = () => within(nav()).getAllByRole('link').find((link) => link.getAttribute('aria-current') === 'page')?.textContent;
const cards = () => screen.getAllByRole('heading', { level: 2 }).filter((heading) => heading.id.startsWith('settings-')).map((heading) => heading.textContent);
const showEssentials = () => screen.getByRole<HTMLInputElement>('checkbox', { name: 'Show Essentials' });
const showEssentialsRow = () => showEssentials().closest('.setting')!;

describe('Essentials', () => {
  it('is the first page and the one Settings opens on, with a card per topic', () => {
    openSettings();

    expect(within(nav()).getAllByRole('link')[0]!.textContent).toBe('Essentials');
    expect(currentPage()).toBe('Essentials');
    expect(cards()).toEqual(['New Sessions', 'Approvals', 'Agents', 'Git', 'Keybindings']);
    for (const name of ['Name new Sessions with a model', 'Enable OpenCode', 'Delete branch when merged', 'Single-key shortcuts']) {
      expect(screen.getByRole('checkbox', { name })).toBeTruthy();
    }
    expect(screen.getByText('Default agent')).toBeTruthy();
    expect(screen.getByText('New Sessions start in')).toBeTruthy();
  });

  it('changes the same setting as its own section', async () => {
    openSettings();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Delete branch when merged' }));
    settingsPage('Git');

    await waitFor(() => expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Delete branch when merged' }).checked).toBe(true));
  });

  it('shows the naming agent and model once naming is on', async () => {
    const main = openSettings();
    expect(screen.queryByText('Naming agent')).toBeNull();

    await act(() => main.invoke('settings.set', { smartNames: { on: true, agent: 'OpenCode' } }));

    expect(screen.getByText('Naming agent')).toBeTruthy();
    expect(screen.getByText('Naming model')).toBeTruthy();
  });

  it.each(['Sessions', 'Approvals', 'Git', 'Keybindings'])('links to the whole %s page', (title) => {
    openSettings();

    fireEvent.click(screen.getByRole('link', { name: `All ${title} settings` }));

    expect(currentPage()).toBe(title);
  });

  it('hides from its own page, then lights up for a few seconds the setting that brings it back', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const main = openSettings();

    fireEvent.click(screen.getByRole('button', { name: 'Hide this page' }));

    expect(main.calls('settings.set')).toEqual([{ showEssentials: false }]);
    expect(currentPage()).toBe('Appearance');
    await waitFor(() => expect(showEssentials().checked).toBe(false));
    expect(within(nav()).queryByRole('link', { name: 'Essentials' })).toBeNull();
    expect(document.activeElement).toBe(showEssentials());
    expect(showEssentialsRow().classList.contains('glow')).toBe(true);

    act(() => void vi.advanceTimersByTime(3000));
    expect(showEssentialsRow().classList.contains('glow')).toBe(false);

    fireEvent.click(showEssentials());
    await waitFor(() => expect(within(nav()).getByRole('link', { name: 'Essentials' })).toBeTruthy());
    expect(currentPage()).toBe('Appearance');
  });

  it('once hidden, leaves Settings to open on Sessions, from the welcome too', async () => {
    const main = new FakeMain({ environments: [native] });
    await main.invoke('settings.set', { showEssentials: false });

    openSettings(main);

    expect(currentPage()).toBe('Sessions');
  });

  it('leaves its settings to their own sections in a search', () => {
    openSettings();
    const search = (query: string) => fireEvent.change(screen.getByRole('searchbox', { name: 'Search settings' }), { target: { value: query } });

    search('Delete branch when merged');
    expect(screen.getAllByRole('checkbox', { name: 'Delete branch when merged' })).toHaveLength(1);
    expect(cards()).toEqual(['Branches']);

    search('essentials');
    expect(cards()).toEqual(['Appearance']);
    expect(showEssentials()).toBeTruthy();
  });
});
