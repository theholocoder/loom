import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import type { AgentAttachment, EnvironmentStatus, Project, Session, TranscriptItem } from '../../src/shared/api';
import { FakeMain } from './fake-main';
import { openFromSidebar } from './sidebar';

afterEach(cleanup);

const project: Project = {
  id: 1,
  name: 'web-app',
  color: 'blue',
  defaultAgent: 'OpenCode',
  branchPrefix: 'loom',
  checkout: { environmentId: 'native', path: '/home/dev/web-app' },
  forge: { state: 'available', checking: false, kind: 'github', repository: 'acme/web-app' },
};

const session: Session = {
  id: 7,
  projectId: 1,
  title: 'Restyle the home page',
  workingCopy: { kind: 'checkout', path: '/home/dev/web-app' },
  agent: 'OpenCode',
  status: 'waiting',
  waitingReason: 'finished',
  unread: false,
  createdAt: 1,
  updatedAt: 1,
};

const environment = (state: EnvironmentStatus['state']): EnvironmentStatus => ({ id: 'native', label: 'This machine', state });

const image = (name: string, more: Partial<AgentAttachment> = {}): AgentAttachment => ({ name, mimeType: 'image/png', size: 3, hash: 'ab'.repeat(32), path: `shots/${name}`, ...more });

function opened(attachments: AgentAttachment[], { text = 'The home page is restyled.', state = 'connected' as EnvironmentStatus['state'], read = (_: { index: number }): Uint8Array => new Uint8Array([1, 2, 3]) } = {}) {
  const main = new FakeMain({ projects: [project], sessions: [session], environments: [environment(state)] }, { 'sessions.agentImage': read });
  const items: TranscriptItem[] = [
    { kind: 'user', id: 0, text: 'Restyle it' },
    { kind: 'agent', id: 1, text, streaming: false, attachments },
  ];
  main.publish('transcript', items, { sessionId: session.id });
  render(
    <ApiProvider api={main}>
      <App />
    </ApiProvider>,
  );
  openFromSidebar(session.title);
  const conversation = within(screen.getByRole('log', { name: 'Conversation' }));
  return { main, conversation, chips: () => within(conversation.getByRole('list', { name: 'Attachments' })) };
}

describe("the agent's images", () => {
  it('are listed under its answer, read from their copies', async () => {
    const { main, chips } = opened([image('home.png', { caption: 'Home, light' }), image('cart.png')]);

    expect(await chips().findByRole('img', { name: 'Preview of home.png' })).toBeTruthy();
    expect(chips().getAllByRole('listitem').map((li) => li.textContent)).toEqual(['home.pngHome, light', 'cart.png']);
    expect(main.calls('sessions.agentImage')).toEqual(
      expect.arrayContaining([
        { id: session.id, itemId: 1, index: 0 },
        { id: session.id, itemId: 1, index: 1 },
      ]),
    );
  });

  it('shows where the text puts it, and only those Loom filed', async () => {
    const { conversation } = opened([image('home.png', { inline: true, caption: 'Home' })], { text: 'Now: ![Home](shots/home.png)\n\nAnd ![Logo](https://example.com/logo.png)' });

    const markdown = within(conversation.getByText(/Now:/).closest('.md') as HTMLElement);
    expect(await markdown.findByRole('img', { name: 'Preview of home.png' })).toBeTruthy();
    expect(markdown.getAllByRole('img')).toHaveLength(1);
    expect(markdown.getByText('Logo')).toBeTruthy();
  });

  it('counts an image once when it opens from the text, and goes on to the others of the answer', async () => {
    const { conversation, chips } = opened([image('home.png', { inline: true }), image('cart.png')], { text: 'Now: ![Home](shots/home.png)' });
    const markdown = within(conversation.getByText(/Now:/).closest('.md') as HTMLElement);
    await chips().findByRole('button', { name: 'Open home.png' });
    await chips().findByRole('button', { name: 'Open cart.png' });

    fireEvent.click(await markdown.findByRole('button', { name: 'Open home.png' }));
    expect(within(screen.getByRole('dialog', { name: 'home.png' })).getByText('1 / 2')).toBeTruthy();
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });

    expect(within(screen.getByRole('dialog', { name: 'cart.png' })).getByText('2 / 2')).toBeTruthy();
  });

  it('opens from the text even when its copy in the list could not be read', async () => {
    let reads = 0;
    const { conversation, chips } = opened([image('home.png', { inline: true })], {
      text: 'Now: ![Home](shots/home.png)',
      read: () => {
        if (reads++ > 0) throw new Error('Loom no longer has "home.png".');
        return new Uint8Array([1, 2, 3]);
      },
    });
    const markdown = within(conversation.getByText(/Now:/).closest('.md') as HTMLElement);
    expect(await chips().findByText('Image unavailable')).toBeTruthy();

    fireEvent.click(await markdown.findByRole('button', { name: 'Open home.png' }));

    expect(within(screen.getByRole('dialog', { name: 'home.png' })).getByRole('img', { name: 'home.png' })).toBeTruthy();
  });

  it('shows "Image unavailable" once its copy is gone', async () => {
    const { chips } = opened([image('home.png')], {
      read: () => {
        throw new Error('Loom no longer has "home.png".');
      },
    });

    expect(await chips().findByText('Image unavailable')).toBeTruthy();
  });

  it('says the Environment is not running, and shows once it is back', async () => {
    const { main, chips } = opened([image('home.png'), image('chart.png', { kept: true, path: undefined })], { state: 'disconnected' });

    expect(chips().getByText('Environment not running')).toBeTruthy();
    expect(await chips().findByRole('img', { name: 'Preview of chart.png' })).toBeTruthy();
    expect(main.calls('sessions.agentImage')).toEqual([{ id: session.id, itemId: 1, index: 1 }]);

    act(() => main.publish('environments', [environment('connected')]));

    expect(await chips().findByRole('img', { name: 'Preview of home.png' })).toBeTruthy();
    expect(chips().queryByText('Environment not running')).toBeNull();
  });
});
