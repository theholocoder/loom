import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { RendererSubscriptions, type Renderer } from '../../src/main/ipc';
import { Topic } from '../../src/main/topic';
import { connect } from '../../src/renderer/connect';
import type { LoomApi, TranscriptItem } from '../../src/shared/api';
import { IPC, type PageLoadId } from '../../src/shared/ipc-channels';
import type { PreloadedApi } from '../../src/shared/list-changes';

const page = 'page-1' as PageLoadId;

const said = (id: number, text: string): TranscriptItem => ({ id, kind: 'agent', text, streaming: false });

function window(items: TranscriptItem[]) {
  const transcript = new Topic(items);
  const subscriptions = new RendererSubscriptions({ subscribe: (_topic: string, listener: (value: TranscriptItem[]) => void) => transcript.subscribe(listener) } as unknown as LoomApi);
  const sent: string[] = [];
  let received: (value: unknown) => void = () => {};
  const renderer: Renderer = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    isCrashed: () => false,
    mainFrame: { isDestroyed: () => false },
    send: (channel: string, _page: unknown, _subscription: unknown, value: unknown) => {
      expect(channel).toBe(IPC.topic);
      const copy = JSON.stringify(value);
      sent.push(copy);
      received(JSON.parse(copy));
    },
  });
  const api = connect({
    subscribe: (topic: 'transcript', listener: (value: unknown) => void, params: unknown) => {
      received = listener;
      subscriptions.subscribe(renderer, page, 1, topic, params);
      return () => subscriptions.unsubscribe(renderer, page, 1);
    },
  } as unknown as PreloadedApi);
  const shown: TranscriptItem[][] = [];
  api.subscribe('transcript', (value) => shown.push(value), { sessionId: 1 });
  return { transcript, sent, shown };
}

describe('a transcript sent to the window', () => {
  it('shows the same items as main has, however they change', () => {
    const { transcript, shown } = window([]);
    const states: TranscriptItem[][] = [
      [said(0, 'one')],
      [said(0, 'one'), said(1, 'two'), said(2, 'three')],
      [said(0, 'one'), said(1, 'two, edited'), said(2, 'three')],
      [said(0, 'one')],
      [],
      [said(0, 'again'), said(1, 'and again')],
    ];
    for (const state of states) transcript.set(state);

    expect(shown).toEqual([[], ...states]);
  });

  it('sends only what changed, so a long conversation costs no more to stream into than a short one', () => {
    const long = Array.from({ length: 200 }, (_, id) => said(id, 'x'.repeat(5_000)));
    const { transcript, sent, shown } = window(long);
    transcript.set([...long, said(200, 'a new chunk')]);

    expect(sent.at(-1)!.length).toBeLessThan(200);
    expect(shown.at(-1)).toHaveLength(201);
  });

  it('keeps the items that did not change, and the lists it already gave', () => {
    const first = [said(0, 'one'), said(1, 'two')];
    const { transcript, shown } = window(first);
    transcript.set([first[0]!, said(1, 'two, longer')]);

    expect(shown[1]![0]).toBe(shown[0]![0]);
    expect(shown[0]).toEqual(first);
  });
});
