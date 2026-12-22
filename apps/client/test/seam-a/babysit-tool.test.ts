import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { TranscriptItem } from '../../src/shared/api';
import { BRANCH, GITHUB, QUIET_WINDOW, URLS, babysat, nextCard, pollEnded, ready, sessionOf, signedIn } from './babysit';
import { git, startMain, tempMachine, until, waitFor, type AcpTurn, type MainHarness } from './harness';

const callsTheTool: AcpTurn = { chunks: [{ loomTool: { name: 'babysit_merge_request' } }, 'Done.'] };
const answers = (items: TranscriptItem[]) =>
  items.flatMap((i) => (i.kind === 'tool' && i.title === 'loom_babysit_merge_request' && i.status !== 'running' ? [{ status: i.status, output: i.output }] : []));

async function answerOf(main: MainHarness, id: number) {
  const items = await waitFor(main.api, 'transcript', (list) => answers(list).length === 1, { sessionId: id });
  return answers(items)[0]!;
}

describe('babysit_merge_request', () => {
  it('finds the Merge request the agent just opened, before its turn ends', async () => {
    const { main, id } = await babysat('gh', {}, { turns: [callsTheTool] });

    const { status, output } = await answerOf(main, id);

    expect(status).toBe('completed');
    expect(output).toContain(URLS.gh);
  });

  it('turns Babysit back on, leaves auto-prompt off, and says news goes to the user', async () => {
    const { main, id } = await babysat('gh', {}, { turns: [{ chunks: ['Done.'] }, callsTheTool] });
    await main.api.invoke('sessions.setBabysitting', { id, on: false });
    await waitFor(main.api, 'sessions', (list) => sessionOf(list, id).babysit === undefined);

    await main.api.invoke('sessions.send', { id, prompt: 'Watch the pull request' });

    expect((await answerOf(main, id)).output).toContain('tells the user, not you');
    const session = sessionOf(await waitFor(main.api, 'sessions', (list) => sessionOf(list, id).babysit !== undefined), id);
    expect(session.babysitOff).toBeUndefined();
    expect(session.autoPrompt).toBeUndefined();
  });

  it('says news starts the next turn when auto-prompt is on', async () => {
    const { main, id } = await babysat('gh', {}, { turns: [{ chunks: ['Done.'] }, callsTheTool] });
    await main.api.invoke('sessions.setAutoPrompt', { id, on: true });

    await main.api.invoke('sessions.send', { id, prompt: 'Watch the pull request' });

    expect((await answerOf(main, id)).output).toContain('starts your next turn');
  });

  it('is refused when the branch has no open Merge request', async () => {
    const { main, id, checkout } = await babysat('gh', {}, { turns: [{ chunks: ['Done.'] }, callsTheTool] });
    git(checkout, 'checkout', '--quiet', '-b', `${BRANCH}-again`);

    await main.api.invoke('sessions.send', { id, prompt: 'Watch the pull request' });

    const { status, output } = await answerOf(main, id);
    expect(status).toBe('failed');
    expect(output).toContain('link_merge_request');
  });

  it('says the lookup failed, not that there is no Merge request, when the Forge is unreachable', async () => {
    const { main, id, forge } = await babysat('gh', {}, { turns: [{ chunks: ['Done.'] }, callsTheTool] });
    forge({}, { listFails: 'error connecting to api.github.com' });

    await main.api.invoke('sessions.send', { id, prompt: 'Watch the pull request' });

    const { status, output } = await answerOf(main, id);
    expect(status).toBe('failed');
    expect(output).toContain("couldn't look up");
    expect(output).not.toContain('found no open');
  });

  it.skipIf(process.platform === 'win32')('waits for the Merge request the agent just linked from another branch', async () => {
    const links = { loomTool: { name: 'link_merge_request', arguments: { number: 40 } } };
    const { machine, main, id } = await babysat('gh', {}, { turns: [{ chunks: ['Done.'] }, { chunks: [links, ...callsTheTool.chunks!] }] });
    const other = 'https://github.com/theholocoder/loom/pull/40';
    machine.installForgeCli('gh', { signedInHosts: ['github.com'], mergeRequests: [{ number: 12, url: URLS.gh, branch: BRANCH }, { number: 40, url: other, branch: 'somewhere-else' }] });
    const view = machine.holdCommand('gh', 'pr view 40');

    await main.api.invoke('sessions.send', { id, prompt: 'Watch pull request 40' });
    await until(view.held);
    view.release();

    expect((await answerOf(main, id)).output).toContain(other);
  });

  it('watches a Merge request again once it is reopened', async () => {
    const { main, id, forge, path } = await babysat('gh', {}, { worktree: true, turns: [{ chunks: ['Done.'] }, callsTheTool] });
    writeFileSync(join(path, 'draft.txt'), 'unsaved');
    forge({ state: 'closed' });
    await pollEnded(main);
    await waitFor(main.api, 'sessions', (list) => sessionOf(list, id).waitingReason === 'unsaved-work');
    forge({});

    await main.api.invoke('sessions.send', { id, prompt: 'I reopened it, watch it' });

    expect((await answerOf(main, id)).output).toContain(URLS.gh);
    await waitFor(main.api, 'sessions', (list) => sessionOf(list, id).status === 'waiting' && sessionOf(list, id).mergeRequestState === 'open');
    forge({ comments: [{ id: 1, author: 'bob', body: 'Welcome back', url: `${URLS.gh}#c1` }] });
    await main.elapse(QUIET_WINDOW);
    await main.elapse(QUIET_WINDOW);
    expect((await nextCard(main, id)).items).toMatchObject([{ kind: 'comment', excerpt: 'Welcome back' }]);
  });

  it('is refused on a Merge request merged while Babysit was off', async () => {
    const { main, id, forge } = await babysat('gh', {}, { turns: [{ chunks: ['Done.'] }, callsTheTool] });
    await main.api.invoke('sessions.setBabysitting', { id, on: false });
    forge({ state: 'merged' });

    await main.api.invoke('sessions.send', { id, prompt: 'Watch the pull request' });

    expect((await answerOf(main, id)).status).toBe('failed');
    expect(sessionOf(await main.api.invoke('sessions.list'), id)).toMatchObject({ babysitOff: true, mergeRequestState: 'merged' });
  });

  it('keeps the Merge request and its Auto-merge when called from the default branch', async () => {
    const { machine, main, id, checkout } = await babysat('gh', { draft: true }, { turns: [{ chunks: ['Done.'] }, { chunks: [...callsTheTool.chunks!, { hold: 'on-main' }] }] });
    await main.api.invoke('sessions.setAutoMerge', { id, on: true });
    git(checkout, 'checkout', '--quiet', 'main');

    await main.api.invoke('sessions.send', { id, prompt: 'Watch the pull request' });

    expect((await answerOf(main, id)).status).toBe('failed');
    expect(sessionOf(await main.api.invoke('sessions.list'), id)).toMatchObject({ mergeRequest: { number: 12 }, autoMerge: true });
    git(checkout, 'checkout', '--quiet', BRANCH);
    machine.release('on-main');
  });

  it('finds the Merge request of a folder that became a repository in the same turn', async () => {
    const machine = tempMachine();
    machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, acp: { turns: [{ chunks: [{ hold: 'published' }, ...callsTheTool.chunks!] }] } });
    machine.installForgeCli('gh', { signedInHosts: ['github.com'], mergeRequests: [{ number: 12, url: URLS.gh, branch: BRANCH }] });
    const path = machine.folder('notes');
    const main = await startMain({ machine });
    await waitFor(main.api, 'environments', ready);
    const project = await main.api.invoke('projects.link', { path });
    const { id } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Publish it' });
    git(path, 'init', '--quiet', '-b', 'main');
    machine.commit(path, 'README.md', '# notes\n');
    git(path, 'remote', 'add', 'origin', GITHUB);
    git(path, 'update-ref', 'refs/remotes/origin/main', 'main');
    git(path, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
    git(path, 'checkout', '--quiet', '-b', BRANCH);
    machine.release('published');

    expect((await answerOf(main, id)).output).toContain(URLS.gh);
  });
});
