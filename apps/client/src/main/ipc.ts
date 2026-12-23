import { ipcMain, session, type IpcMainEvent } from 'electron';
import type { CommandName, LoomApi, TopicArgs, TopicName, Unsubscribe } from '../shared/api';
import { IPC, type PageLoadId } from '../shared/ipc-channels';
import { listChange, sentAsChanges } from '../shared/list-changes';
import { answer } from './answer';

export interface Renderer {
  isDestroyed(): boolean;
  isCrashed(): boolean;
  readonly mainFrame: { isDestroyed(): boolean };
  send(channel: string, ...args: unknown[]): void;
  on(event: 'render-process-gone', listener: () => void): unknown;
  on(event: 'destroyed', listener: () => void): unknown;
}

function reachable(renderer: Renderer): boolean {
  return !renderer.isDestroyed() && !renderer.isCrashed() && !renderer.mainFrame.isDestroyed();
}

interface LoadedPage {
  pageLoadId: PageLoadId;
  subscriptions: Map<number, Unsubscribe>;
  earlierPageLoadIds: Set<PageLoadId>;
}

export class RendererSubscriptions {
  private readonly pages = new Map<Renderer, LoadedPage>();

  constructor(private readonly api: LoomApi) {}

  subscribe(renderer: Renderer, pageLoadId: PageLoadId, subscription: number, topic: TopicName, params: unknown): void {
    const page = this.pageForLoad(renderer, pageLoadId);
    if (!page) return;
    const toSend = sentAsChanges(topic) ? changesOnly() : (value: unknown) => value;
    page.subscriptions.set(
      subscription,
      this.api.subscribe(
        topic,
        (value) => {
          if (reachable(renderer)) renderer.send(IPC.topic, pageLoadId, subscription, toSend(value));
        },
        ...((params === undefined ? [] : [params]) as TopicArgs<TopicName>),
      ),
    );
  }

  unsubscribe(renderer: Renderer, pageLoadId: PageLoadId, subscription: number): void {
    const page = this.pages.get(renderer);
    if (page?.pageLoadId !== pageLoadId) return;
    page.subscriptions.get(subscription)?.();
    page.subscriptions.delete(subscription);
  }

  private pageForLoad(renderer: Renderer, pageLoadId: PageLoadId): LoadedPage | undefined {
    let page = this.pages.get(renderer);
    if (!page) {
      const created: LoadedPage = { pageLoadId, subscriptions: new Map(), earlierPageLoadIds: new Set() };
      this.pages.set(renderer, created);
      renderer.on('render-process-gone', () => endSubscriptions(created));
      renderer.on('destroyed', () => {
        endSubscriptions(created);
        this.pages.delete(renderer);
      });
      page = created;
    }
    if (page.pageLoadId === pageLoadId) return page;
    if (page.earlierPageLoadIds.has(pageLoadId)) return undefined;
    endSubscriptions(page);
    page.earlierPageLoadIds.add(page.pageLoadId);
    page.pageLoadId = pageLoadId;
    return page;
  }
}

function changesOnly(): (value: unknown) => unknown {
  let sent: readonly unknown[] = [];
  return (value) => {
    const list = value as readonly unknown[];
    const change = listChange(sent, list);
    sent = list;
    return change;
  };
}

function endSubscriptions(page: LoadedPage): void {
  for (const unsubscribe of page.subscriptions.values()) unsubscribe();
  page.subscriptions.clear();
}

function fromLoomsWindow({ sender, senderFrame }: IpcMainEvent): boolean {
  return sender.session === session.defaultSession && senderFrame === sender.mainFrame;
}

export function serveApi(api: LoomApi): void {
  // Sent like topic values, not with ipcMain.handle: Electron delivers a handle's reply out of order with them.
  ipcMain.on(IPC.invoke, async (event, pageLoadId: PageLoadId, call: number, command: CommandName, params: unknown) => {
    if (!fromLoomsWindow(event)) return;
    const sender = event.sender;
    const answered = await answer(api, command, params);
    if (reachable(sender)) sender.send(IPC.answer, pageLoadId, call, answered);
  });

  const subscriptions = new RendererSubscriptions(api);
  ipcMain.on(IPC.subscribe, (event, pageLoadId: PageLoadId, subscription: number, topic: TopicName, params: unknown) => {
    if (!fromLoomsWindow(event)) return;
    try {
      subscriptions.subscribe(event.sender, pageLoadId, subscription, topic, params);
    } catch (error) {
      console.error(`renderer subscription to "${topic}" refused:`, error);
    }
  });
  ipcMain.on(IPC.unsubscribe, (event, pageLoadId: PageLoadId, subscription: number) => fromLoomsWindow(event) && subscriptions.unsubscribe(event.sender, pageLoadId, subscription));
}
