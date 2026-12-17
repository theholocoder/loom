// Exposes main to the renderer as `window.loom`, over IPC.
import { hookupIpc } from '@sentry/electron/preload-namespaced';
import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { LoomApi } from '../shared/api';
import { rendererTelemetryOf } from '../shared/telemetry';
import { IPC, type CommandAnswer } from '../shared/ipc-channels';

const listeners = new Map<number, (value: unknown) => void>();
let nextSubscription = 1;
const calls = new Map<number, (answer: CommandAnswer) => void>();
let nextCall = 1;

ipcRenderer.on(IPC.topic, (_event, subscription: number, value: unknown) => {
  listeners.get(subscription)?.(value);
});
ipcRenderer.on(IPC.answer, (_event, call: number, answer: CommandAnswer) => {
  calls.get(call)?.(answer);
  calls.delete(call);
});

const api: LoomApi = {
  invoke: async (command, ...params) => {
    const call = nextCall++;
    const answer = await new Promise<CommandAnswer>((resolve) => {
      calls.set(call, resolve);
      ipcRenderer.send(IPC.invoke, call, command, params[0]);
    });
    if ('error' in answer) throw new Error(answer.error);
    return answer.result as never;
  },
  subscribe: (topic, listener, ...params) => {
    const subscription = nextSubscription++;
    listeners.set(subscription, listener as (value: unknown) => void);
    ipcRenderer.send(IPC.subscribe, subscription, topic, params[0]);
    return () => {
      listeners.delete(subscription);
      ipcRenderer.send(IPC.unsubscribe, subscription);
    };
  },
  pathOf: (file) => webUtils.getPathForFile(file),
};

contextBridge.exposeInMainWorld('loom', api);

// When main reports errors (main/telemetry.ts), it says so on the command
// line: the renderer then reports through main, over Sentry's own IPC.
const telemetry = rendererTelemetryOf(process.argv);
if (telemetry) {
  hookupIpc();
  contextBridge.exposeInMainWorld('loomTelemetry', telemetry);
}
