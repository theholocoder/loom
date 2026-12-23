import { describe, expect, it } from 'vitest';
import { eventually, waitFor, type AcpTurn, type MainHarness } from './harness';
import { ran, toolCards, withBrowser, type StandInPage } from './browser';
import { loomTool } from './nested-sessions';

type Chunk = NonNullable<AcpTurn['after']>[number];

const CHILD = 'ses_child';
const child = (status: string): Chunk => ({ notify: { method: 'opencode/session/child_update', params: { rootSessionId: '$ROOT', childSessionId: CHILD, parentSessionId: '$ROOT', depth: 1, title: 'Check the page', type: 'status', status } } });
const bySubagent = (name: string, args: Record<string, unknown> = {}, more: object = {}): Chunk => ({ loomTool: { ...loomTool(name, args).loomTool, from: CHILD, ...more } });
const opens = loomTool('browser_open', { address: '3000' });
const LOOK = { image: true };

const subagentCards = async (main: MainHarness, sessionId: number, calls: number) => {
  const items = await waitFor(main.api, 'subagentTranscript', (all) => toolCards(all).filter(({ status }) => status !== 'running').length >= calls, { sessionId, subagentId: CHILD });
  return toolCards(items);
};
const numbered = () => {
  let taken = 0;
  return (page: StandInPage) => (page.screenshot = async () => new TextEncoder().encode(`screenshot ${++taken}`));
};
const seen = async (main: MainHarness, id: number, images: { name: string; hash: string }[] = []) =>
  Promise.all(images.map(async ({ name, hash }) => new TextDecoder().decode(await main.api.invoke('sessions.attachment', { id, name, hash }))));

describe('a Subagent’s browser calls', () => {
  it('have the Browser card, with their screenshots, in the Subagent’s own transcript', async () => {
    const { main, id } = await withBrowser({ prepare: numbered(), turns: [{ chunks: [opens, child('running'), bySubagent('browser_snapshot', LOOK), loomTool('browser_snapshot', LOOK), child('completed'), 'Done.'] }] });

    const [, own] = await ran(main, id, 2);
    const [theirs] = await subagentCards(main, id, 1);

    expect(theirs).toMatchObject({ name: 'Browser', subject: 'Read the page and take a screenshot', status: 'completed' });
    expect(await seen(main, id, theirs!.images)).toEqual(['screenshot 1']);
    expect(await seen(main, id, own!.images)).toEqual(['screenshot 2']);
  });

  it('never put a screenshot on the main agent’s card, even one the Subagent has not reported', async () => {
    const { main, id } = await withBrowser({ prepare: numbered(), turns: [{ chunks: [opens, child('running'), bySubagent('browser_snapshot', LOOK, { unreported: true }), loomTool('browser_status'), child('completed'), loomTool('browser_snapshot', LOOK), 'Done.'] }] });

    const [, status, own] = await ran(main, id, 3);

    expect(status!.images).toBeUndefined();
    expect(await seen(main, id, own!.images)).toEqual(['screenshot 2']);
  });

  it('never put a screenshot on the main agent’s card when the Subagent ends during its call', async () => {
    let finish: (() => void) | undefined;
    const slow = (page: StandInPage) => (page.screenshot = () => new Promise((taken) => (finish = () => taken(new TextEncoder().encode('theirs')))));
    const { main, id, machine } = await withBrowser({ prepare: slow, turns: [{ chunks: [opens, child('running'), bySubagent('browser_snapshot', LOOK, { unreported: true, unawaited: true }), { hold: 'taking' }, child('completed'), loomTool('browser_snapshot'), 'Done.'] }] });
    await eventually(() => finish);
    machine.release('taking');
    await waitFor(main.api, 'subagents', ([one]) => one?.status === 'completed', { sessionId: id });
    finish!();

    const [, own] = await ran(main, id, 2);

    expect(own).toMatchObject({ name: 'Browser', status: 'completed' });
    expect(own!.images).toBeUndefined();
  });

  it('keep their screenshots when the main agent’s run ends first', async () => {
    const { main, id, machine } = await withBrowser({ prepare: numbered(), turns: [{ chunks: [opens, child('running'), 'Done.'], after: [{ hold: 'later' }, bySubagent('browser_snapshot', LOOK), child('completed')] }] });
    await waitFor(main.api, 'transcript', (items) => items.some((item) => item.kind === 'agent' && !!item.endedRun), { sessionId: id });
    machine.release('later');

    const [theirs] = await subagentCards(main, id, 1);

    expect(theirs!.name).toBe('Browser');
    expect(await seen(main, id, theirs!.images)).toEqual(['screenshot 1']);
  });
});
