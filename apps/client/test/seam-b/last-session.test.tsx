import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import type { Project, Session } from '../../src/shared/api';
import { DEFAULT_SETTINGS } from '../../src/shared/settings';
import { FakeMain } from './fake-main';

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

const session = (id: number, title: string, more: Partial<Session> = {}): Session => ({
  id,
  projectId: 1,
  title,
  workingCopy: { kind: 'checkout', path: '/home/dev/billing-api' },
  agent: 'OpenCode',
  status: 'waiting',
  waitingReason: 'finished',
  unread: false,
  createdAt: 1,
  updatedAt: 1,
  ...more,
});

const fixLogin = session(7, 'Fix login');
const addExport = session(8, 'Add export');

function start(sessions: Session[], lastSession: number | undefined, projects: Project[] = [project]) {
  const main = new FakeMain({ projects, sessions, settings: { ...DEFAULT_SETTINGS, lastSession } });
  render(
    <ApiProvider api={main}>
      <App />
    </ApiProvider>,
  );
  return main;
}

const header = () => screen.queryByRole('region', { name: 'Session header' });

describe('starting Loom', () => {
  it('opens the Session shown when Loom was closed', async () => {
    start([fixLogin, addExport], 8);
    expect(within(await screen.findByRole('region', { name: 'Session header' })).getByText('Add export')).toBeTruthy();
  });

  it('opens an Archived Session, read as it is', async () => {
    start([fixLogin, session(8, 'Add export', { status: 'archived', waitingReason: undefined })], 8);
    expect(within(await screen.findByRole('region', { name: 'Session header' })).getByText('Add export')).toBeTruthy();
  });

  it('shows no Session when the last one was deleted', async () => {
    start([fixLogin], 8);
    expect(await screen.findByText('No Session selected.')).toBeTruthy();
    expect(header()).toBeNull();
  });

  it("shows no Session when the last one's Project was Removed", async () => {
    const other: Project = { ...project, id: 2, name: 'web' };
    start([fixLogin, session(8, 'Add export', { projectId: 1, status: 'archived', waitingReason: undefined })], 8, [other]);
    expect(await screen.findByText('No Session selected.')).toBeTruthy();
    expect(header()).toBeNull();
  });

  it('shows no Session the first time Loom starts', async () => {
    start([fixLogin], undefined);
    expect(await screen.findByText('No Session selected.')).toBeTruthy();
  });

  it('opens the last Session once, leaving what the user opens after', async () => {
    const main = start([fixLogin, addExport], 8);
    await screen.findByRole('region', { name: 'Session header' });
    fireEvent.click(within(screen.getByRole('complementary', { name: 'Inbox' })).getByRole('button', { name: 'Fix login' }));
    act(() => main.publish('settings', { ...DEFAULT_SETTINGS, lastSession: 8 }));
    expect(within(header()!).getByText('Fix login')).toBeTruthy();
  });
});
