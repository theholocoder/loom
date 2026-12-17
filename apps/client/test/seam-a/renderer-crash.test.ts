import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import type { LoomApi } from '../../src/shared/api';
import { IPC, type PageLoadId } from '../../src/shared/ipc-channels';
import { RendererSubscriptions, type Renderer } from '../../src/main/ipc';
import { recoverFromCrashes, RELOAD_AGAIN_AFTER_MS } from '../../src/main/renderer-crash';
import { Topic } from '../../src/main/topic';

const page1 = 'page-1' as PageLoadId;
const page2 = 'page-2' as PageLoadId;

class FakeRenderer extends EventEmitter implements Renderer {
  sent: unknown[][] = [];
  destroyed = false;
  crashed = false;
  mainFrame = { destroyed: false, isDestroyed: () => this.mainFrame.destroyed };

  isDestroyed(): boolean {
    return this.destroyed;
  }

  isCrashed(): boolean {
    return this.crashed;
  }

  send(channel: string, ...args: unknown[]): void {
    this.sent.push([channel, ...args]);
  }

  crash(): void {
    this.crashed = true;
    this.emit('render-process-gone', {}, { reason: 'oom', exitCode: 133 });
  }

  reload(): void {
    this.crashed = false;
    this.sent = [];
  }
}

function serving() {
  const settings = new Topic(1);
  let listening = 0;
  const api = {
    subscribe: (_topic: string, listener: (value: number) => void) => {
      listening++;
      const unsubscribe = settings.subscribe(listener);
      return () => {
        listening--;
        unsubscribe();
      };
    },
  } as unknown as LoomApi;
  return { settings, subscriptions: new RendererSubscriptions(api), listening: () => listening };
}

describe("a renderer's topic subscriptions", () => {
  it("send each topic's value to the renderer, tagged with the page that subscribed", () => {
    const { settings, subscriptions } = serving();
    const renderer = new FakeRenderer();
    subscriptions.subscribe(renderer, page1, 1, 'settings', undefined);
    settings.set(2);
    expect(renderer.sent).toEqual([
      [IPC.topic, page1, 1, 1],
      [IPC.topic, page1, 1, 2],
    ]);
  });

  it('end when the renderer crashes, and nothing more is sent to it', () => {
    const { settings, subscriptions, listening } = serving();
    const renderer = new FakeRenderer();
    subscriptions.subscribe(renderer, page1, 1, 'settings', undefined);
    subscriptions.subscribe(renderer, page1, 2, 'settings', undefined);
    renderer.crash();
    settings.set(2);
    expect(listening()).toBe(0);
    expect(renderer.sent).toEqual([
      [IPC.topic, page1, 1, 1],
      [IPC.topic, page1, 2, 1],
    ]);
  });

  it('send nothing to a renderer that crashed before Electron said so', () => {
    const { settings, subscriptions } = serving();
    const renderer = new FakeRenderer();
    subscriptions.subscribe(renderer, page1, 1, 'settings', undefined);
    renderer.crashed = true;
    settings.set(2);
    expect(renderer.sent).toEqual([[IPC.topic, page1, 1, 1]]);
  });

  it('send nothing once the main frame is gone', () => {
    const { settings, subscriptions } = serving();
    const renderer = new FakeRenderer();
    subscriptions.subscribe(renderer, page1, 1, 'settings', undefined);
    renderer.mainFrame.destroyed = true;
    settings.set(2);
    expect(renderer.sent).toEqual([[IPC.topic, page1, 1, 1]]);
  });

  it('start afresh for the reloaded renderer, with the same subscription numbers', () => {
    const { settings, subscriptions, listening } = serving();
    const renderer = new FakeRenderer();
    subscriptions.subscribe(renderer, page1, 1, 'settings', undefined);
    renderer.crash();
    renderer.reload();
    subscriptions.subscribe(renderer, page2, 1, 'settings', undefined);
    settings.set(2);
    expect(listening()).toBe(1);
    expect(renderer.sent).toEqual([
      [IPC.topic, page2, 1, 1],
      [IPC.topic, page2, 1, 2],
    ]);
  });

  it("end when the renderer loads a new page without crashing, so the new page's numbers get only its own values", () => {
    const { settings, subscriptions, listening } = serving();
    const renderer = new FakeRenderer();
    subscriptions.subscribe(renderer, page1, 1, 'settings', undefined);
    subscriptions.subscribe(renderer, page1, 2, 'settings', undefined);
    renderer.reload();
    subscriptions.subscribe(renderer, page2, 1, 'settings', undefined);
    settings.set(2);
    expect(listening()).toBe(1);
    expect(renderer.sent).toEqual([
      [IPC.topic, page2, 1, 1],
      [IPC.topic, page2, 1, 2],
    ]);
  });

  it("tag what the old page's subscriptions send before the new page subscribes with the old page", () => {
    const { settings, subscriptions } = serving();
    const renderer = new FakeRenderer();
    subscriptions.subscribe(renderer, page1, 1, 'settings', undefined);
    renderer.reload();
    settings.set(2);
    expect(renderer.sent).toEqual([[IPC.topic, page1, 1, 2]]);
  });

  it("ignore an unsubscribe from a page that is gone, keeping the new page's subscription with that number", () => {
    const { settings, subscriptions, listening } = serving();
    const renderer = new FakeRenderer();
    subscriptions.subscribe(renderer, page1, 1, 'settings', undefined);
    renderer.reload();
    subscriptions.subscribe(renderer, page2, 1, 'settings', undefined);
    subscriptions.unsubscribe(renderer, page1, 1);
    settings.set(2);
    expect(listening()).toBe(1);
    expect(renderer.sent).toEqual([
      [IPC.topic, page2, 1, 1],
      [IPC.topic, page2, 1, 2],
    ]);
  });

  it('ignore a subscribe that arrives late from an earlier page', () => {
    const { subscriptions, listening } = serving();
    const renderer = new FakeRenderer();
    subscriptions.subscribe(renderer, page1, 1, 'settings', undefined);
    renderer.reload();
    subscriptions.subscribe(renderer, page2, 1, 'settings', undefined);
    subscriptions.subscribe(renderer, page1, 2, 'settings', undefined);
    expect(listening()).toBe(1);
    expect(renderer.sent).toEqual([[IPC.topic, page2, 1, 1]]);
  });

  it('end one subscription when its page unsubscribes', () => {
    const { subscriptions, listening } = serving();
    const renderer = new FakeRenderer();
    subscriptions.subscribe(renderer, page1, 1, 'settings', undefined);
    subscriptions.subscribe(renderer, page1, 2, 'settings', undefined);
    subscriptions.unsubscribe(renderer, page1, 1);
    expect(listening()).toBe(1);
  });

  it('end when the renderer is destroyed', () => {
    const { subscriptions, listening } = serving();
    const renderer = new FakeRenderer();
    subscriptions.subscribe(renderer, page1, 1, 'settings', undefined);
    renderer.destroyed = true;
    renderer.emit('destroyed');
    expect(listening()).toBe(0);
  });
});

describe('after the window crashes', () => {
  function recovering() {
    let now = 0;
    const done: string[] = [];
    const logged: string[] = [];
    const crashed = recoverFromCrashes({
      now: () => now,
      reload: () => done.push('reload'),
      offerReload: () => done.push('offer'),
      log: (message) => logged.push(message),
    });
    return { crashed, done, logged, later: (ms: number) => (now += ms) };
  }

  it('reloads the window and logs why it crashed', () => {
    const window = recovering();
    window.crashed({ reason: 'oom', exitCode: 133 });
    expect(window.done).toEqual(['reload']);
    expect(window.logged).toEqual(["Loom's window crashed (oom, exit code 133): reloading it"]);
  });

  it('offers to reload, rather than reloading, when it crashes again soon after', () => {
    const window = recovering();
    window.crashed({ reason: 'oom', exitCode: 133 });
    window.later(RELOAD_AGAIN_AFTER_MS - 1);
    window.crashed({ reason: 'crashed', exitCode: 11 });
    expect(window.done).toEqual(['reload', 'offer']);
    expect(window.logged[1]).toBe("Loom's window crashed (crashed, exit code 11) again: offering to reload it");
  });

  it('reloads again on its own when the last reload was long ago', () => {
    const window = recovering();
    window.crashed({ reason: 'oom', exitCode: 133 });
    window.later(RELOAD_AGAIN_AFTER_MS);
    window.crashed({ reason: 'oom', exitCode: 133 });
    expect(window.done).toEqual(['reload', 'reload']);
  });

  it('does nothing when the renderer exits cleanly', () => {
    const window = recovering();
    window.crashed({ reason: 'clean-exit', exitCode: 0 });
    expect(window.done).toEqual([]);
    expect(window.logged).toEqual([]);
  });
});
