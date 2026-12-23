// Exposes main to the renderer as `window.loom`, over IPC.
import { hookupIpc } from '@sentry/electron/preload-namespaced';
import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { PreloadedApi } from '../shared/list-changes';
import { BROWSER_DESIGN_FLAG, BROWSER_PROTOTYPE_CHANNEL, BROWSER_PROTOTYPE_FLAG, type BrowserPrototypeApi, type PrototypeEvent } from '../shared/browser-panel-prototype';
import { rendererTelemetryOf } from '../shared/telemetry';
import { IPC, type CommandAnswer, type PageLoadId } from '../shared/ipc-channels';

const pageLoadId = crypto.randomUUID() as PageLoadId;
const listeners = new Map<number, (value: unknown) => void>();
let nextSubscription = 1;
const calls = new Map<number, (answer: CommandAnswer) => void>();
let nextCall = 1;

ipcRenderer.on(IPC.topic, (_event, load: PageLoadId, subscription: number, value: unknown) => {
  if (load === pageLoadId) listeners.get(subscription)?.(value);
});
ipcRenderer.on(IPC.answer, (_event, load: PageLoadId, call: number, answer: CommandAnswer) => {
  if (load !== pageLoadId) return;
  calls.get(call)?.(answer);
  calls.delete(call);
});

const api: PreloadedApi = {
  invoke: async (command, ...params) => {
    const call = nextCall++;
    const answer = await new Promise<CommandAnswer>((resolve) => {
      calls.set(call, resolve);
      ipcRenderer.send(IPC.invoke, pageLoadId, call, command, params[0]);
    });
    if ('error' in answer) throw new Error(answer.error);
    return answer.result as never;
  },
  subscribe: (topic, listener, ...params) => {
    const subscription = nextSubscription++;
    listeners.set(subscription, listener as (value: unknown) => void);
    ipcRenderer.send(IPC.subscribe, pageLoadId, subscription, topic, params[0]);
    return () => {
      listeners.delete(subscription);
      ipcRenderer.send(IPC.unsubscribe, pageLoadId, subscription);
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

const browserPrototype = process.argv.find((arg) => arg.startsWith(`${BROWSER_PROTOTYPE_FLAG}=`));
if (browserPrototype) {
  const prototypeApi: BrowserPrototypeApi = {
    url: browserPrototype.slice(BROWSER_PROTOTYPE_FLAG.length + 1),
    design: process.argv.find((arg) => arg.startsWith(`${BROWSER_DESIGN_FLAG}=`))?.slice(BROWSER_DESIGN_FLAG.length + 1) ?? '',
    invoke: (command, args) => ipcRenderer.invoke(BROWSER_PROTOTYPE_CHANNEL, command, args),
    onEvent: (listener) => {
      const heard = (_event: unknown, event: PrototypeEvent) => listener(event);
      ipcRenderer.on(BROWSER_PROTOTYPE_CHANNEL, heard);
      return () => ipcRenderer.off(BROWSER_PROTOTYPE_CHANNEL, heard);
    },
  };
  contextBridge.exposeInMainWorld('loomBrowserPrototype', prototypeApi);
}
