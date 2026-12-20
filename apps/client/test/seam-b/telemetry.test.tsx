import { captureException, getClient } from '@sentry/electron/renderer';
import { expect, it } from 'vitest';
import { startTelemetry } from '../../src/renderer/telemetry';

declare const jsdom: { reconfigure(settings: { url: string }): void };

it("reports an error of the window with the frames of Loom's code, and none from its message", async () => {
  jsdom.reconfigure({ url: 'file:///home/erin/Loom%20app/app.asar/out/renderer/index.html' });
  const envelopes: string[] = [];
  const ipc = {
    sendRendererStart: () => {},
    sendScope: () => {},
    sendStatus: () => {},
    sendStructuredLog: () => {},
    sendMetric: () => {},
    sendEnvelope: (body: string | Uint8Array) => envelopes.push(typeof body === 'string' ? body : new TextDecoder().decode(body)),
  };
  Object.assign(window, { __SENTRY_IPC__: { 'sentry-ipc': ipc }, loomTelemetry: { tracesSampleRate: 0, machine: { home: '/home/erin' } } });
  startTelemetry();
  const error = new Error("It is in use\nused by worktree at '/home/erin/wt/feat/secret-name'\n    at secret-name (file:///home/erin/Loom%20app/app.asar/out/renderer/assets/index-abc.js:1:2)");
  error.stack = `Error: ${error.message}\n    at Sidebar (file:///home/erin/Loom%20app/app.asar/out/renderer/assets/index-abc.js:12:34)`;

  captureException(new Error("It couldn't be deleted", { cause: error }));
  await getClient()!.flush();

  const sent = envelopes.find((envelope) => envelope.includes('"exception"'))!;
  expect(sent).not.toContain('secret-name');
  const event = JSON.parse(sent.split('\n').find((line) => line.includes('"exception"'))!);
  expect(event.exception.values[0].stacktrace.frames).toEqual([{ filename: 'app:///out/renderer/assets/index-abc.js', function: 'Sidebar', in_app: true, lineno: 12, colno: 34 }]);
});
