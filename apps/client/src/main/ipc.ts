import { ipcMain, type WebContents } from 'electron';
import type { CommandName, LoomApi, TopicArgs, TopicName, Unsubscribe } from '../shared/api';
import { IPC } from '../shared/ipc-channels';
import { answer } from './answer';

export function serveApi(api: LoomApi): void {
  // Sent like topic values, not with ipcMain.handle: Electron delivers a handle's reply out of order with them.
  ipcMain.on(IPC.invoke, async (event, call: number, command: CommandName, params: unknown) => {
    const sender = event.sender;
    const answered = await answer(api, command, params);
    if (!sender.isDestroyed()) sender.send(IPC.answer, call, answered);
  });

  const subscriptions = new Map<WebContents, Map<number, Unsubscribe>>();
  ipcMain.on(IPC.subscribe, (event, subscription: number, topic: TopicName, params: unknown) => {
    const sender = event.sender;
    let forSender = subscriptions.get(sender);
    if (!forSender) {
      const created = new Map<number, Unsubscribe>();
      subscriptions.set(sender, created);
      sender.once('destroyed', () => {
        for (const unsubscribe of created.values()) unsubscribe();
        subscriptions.delete(sender);
      });
      forSender = created;
    }
    try {
      forSender.set(
        subscription,
        api.subscribe(
          topic,
          (value) => {
            if (!sender.isDestroyed()) sender.send(IPC.topic, subscription, value);
          },
          ...((params === undefined ? [] : [params]) as TopicArgs<TopicName>),
        ),
      );
    } catch (error) {
      console.error(`renderer subscription to "${topic}" refused:`, error);
    }
  });
  ipcMain.on(IPC.unsubscribe, (event, subscription: number) => {
    const forSender = subscriptions.get(event.sender);
    forSender?.get(subscription)?.();
    forSender?.delete(subscription);
  });
}
