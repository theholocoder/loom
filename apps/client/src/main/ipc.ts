import { ipcMain, type WebContents } from 'electron';
import type { CommandName, LoomApi, TopicArgs, TopicName, Unsubscribe } from '../shared/api';
import { IPC, type PageLoadId } from '../shared/ipc-channels';
import { answer } from './answer';

interface LoadedPage {
  pageLoadId: PageLoadId;
  subscriptions: Map<number, Unsubscribe>;
  earlierPageLoadIds: Set<PageLoadId>;
}

export function serveApi(api: LoomApi): void {
  // Sent like topic values, not with ipcMain.handle: Electron delivers a handle's reply out of order with them.
  ipcMain.on(IPC.invoke, async (event, pageLoadId: PageLoadId, call: number, command: CommandName, params: unknown) => {
    const sender = event.sender;
    const answered = await answer(api, command, params);
    if (!sender.isDestroyed()) sender.send(IPC.answer, pageLoadId, call, answered);
  });

  const pages = new Map<WebContents, LoadedPage>();
  const pageForLoad = (sender: WebContents, pageLoadId: PageLoadId): LoadedPage | undefined => {
    let page = pages.get(sender);
    if (!page) {
      const created: LoadedPage = { pageLoadId, subscriptions: new Map(), earlierPageLoadIds: new Set() };
      pages.set(sender, created);
      sender.once('destroyed', () => {
        endSubscriptions(created);
        pages.delete(sender);
      });
      page = created;
    }
    if (page.pageLoadId === pageLoadId) return page;
    if (page.earlierPageLoadIds.has(pageLoadId)) return undefined;
    endSubscriptions(page);
    page.earlierPageLoadIds.add(page.pageLoadId);
    page.pageLoadId = pageLoadId;
    return page;
  };
  ipcMain.on(IPC.subscribe, (event, pageLoadId: PageLoadId, subscription: number, topic: TopicName, params: unknown) => {
    const sender = event.sender;
    const page = pageForLoad(sender, pageLoadId);
    if (!page) return;
    try {
      page.subscriptions.set(
        subscription,
        api.subscribe(
          topic,
          (value) => {
            if (!sender.isDestroyed()) sender.send(IPC.topic, pageLoadId, subscription, value);
          },
          ...((params === undefined ? [] : [params]) as TopicArgs<TopicName>),
        ),
      );
    } catch (error) {
      console.error(`renderer subscription to "${topic}" refused:`, error);
    }
  });
  ipcMain.on(IPC.unsubscribe, (event, pageLoadId: PageLoadId, subscription: number) => {
    const page = pages.get(event.sender);
    if (page?.pageLoadId !== pageLoadId) return;
    page.subscriptions.get(subscription)?.();
    page.subscriptions.delete(subscription);
  });
}

function endSubscriptions(page: LoadedPage): void {
  for (const unsubscribe of page.subscriptions.values()) unsubscribe();
  page.subscriptions.clear();
}
