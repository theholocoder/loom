import { homedir, hostname, userInfo } from 'node:os';
import * as Sentry from '@sentry/electron/main';
import { app } from 'electron';
import type { Feedback, LoomApi } from '../shared/api';
import { eventToSend } from '../shared/reports';
import { scrubBreadcrumb, scrubEvent, scrubLog, scrubMessage, type Machine } from '../shared/scrub';
import { messageFreeStacksIntegration } from '../shared/stacks';
import { rendererTelemetryArgument } from '../shared/telemetry';

/** The `loom` project, which main, the preload and the renderer report to. Public by design: a DSN only lets one send. */
const CLIENT_DSN = 'https://2aaa8ae3b659d349a3c01855068c148f@o4512493613613056.ingest.de.sentry.io/4512493682884688';
const BRIDGE_DSN = 'https://25d24005fab079cf86c4e9ca086a4b1d@o4512493613613056.ingest.de.sentry.io/4512493682950224';

/** The default integrations Loom does without: they gather what the user did, said or had in memory. */
const DROPPED_INTEGRATIONS = new Set([
  'Console',
  'LocalVariables',
  'Screenshots',
  'ElectronNet',
]);

export interface Telemetry {
  rendererArguments: string[];
  sendFeedback?: (feedback: Feedback) => void;
  watch(api: LoomApi): () => void;
}

function machine(): Machine {
  const names: Machine = { home: homedir() };
  try {
    names.user = userInfo().username;
  } catch {
  }
  names.host = hostname();
  return names;
}

function wanted(selfTesting: boolean): boolean {
  if (process.env.LOOM_SENTRY === '0') return false;
  if (process.env.LOOM_SENTRY === '1') return true;
  return app.isPackaged && !selfTesting;
}

export function startTelemetry({ selfTesting }: { selfTesting: boolean }): Telemetry {
  if (!wanted(selfTesting)) return { rendererArguments: [], watch: () => () => {} };
  const names = machine();
  const release = `loom@${app.getVersion()}`;
  const environment = app.isPackaged ? 'production' : 'development';
  const tracesSampleRate = app.isPackaged ? 0.1 : 1;
  Sentry.init({
    dsn: CLIENT_DSN,
    release,
    environment,
    tracesSampleRate,
    attachScreenshot: false,
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      graphQL: { document: false, variables: false },
      genAI: { inputs: false, outputs: false },
      mcp: { inputs: false, outputs: false },
      databaseQueryData: false,
      queues: false,
      stackFrameVariables: false,
    },
    integrations: (defaults) => [
      ...defaults.filter((integration) => !DROPPED_INTEGRATIONS.has(integration.name)),
      messageFreeStacksIntegration(),
      Sentry.startupTracingIntegration(),
      Sentry.captureConsoleIntegration({ levels: ['error'] }),
      Sentry.consoleLoggingIntegration({ levels: ['warn', 'error'] }),
    ],
    beforeSend: (event, hint) => eventToSend(event, hint, names),
    beforeSendTransaction: (event) => scrubEvent(event, names),
    beforeSendSpan: (span) => scrubEvent(span, names),
    beforeBreadcrumb: (crumb) => scrubBreadcrumb(crumb, names),
    beforeSendLog: (log) => scrubLog(log, names),
  });
  process.env.LOOM_BRIDGE_SENTRY_DSN = BRIDGE_DSN;
  process.env.LOOM_SENTRY_RELEASE = release;
  process.env.LOOM_SENTRY_ENVIRONMENT = environment;
  return {
    rendererArguments: [rendererTelemetryArgument({ tracesSampleRate, machine: names })],
    sendFeedback: ({ kind, message, email }) => {
      Sentry.captureFeedback({ message, email, source: 'loom-feedback-form' }, { captureContext: { tags: { feedback_kind: kind } } });
    },
    watch: (api) => watchHealth(api),
  };
}

function watchHealth(api: LoomApi): () => void {
  const stops: (() => void)[] = [];
  const environments = new Map<string, string>();
  stops.push(
    api.subscribe('update', (update) => {
      if (update.state === 'ready') Sentry.logger.info('update downloaded', { version: update.version });
    }),
  );
  let watchingEnvironments = false;
  stops.push(
    api.subscribe('database', (database) => {
      if (database.state === 'damaged') Sentry.logger.error('database damaged', { problem: database.problem });
      if (database.state !== 'ok' || watchingEnvironments) return;
      watchingEnvironments = true;
      stops.push(
        api.subscribe('environments', (list) => {
          for (const environment of list) {
            if (environments.get(environment.id) === environment.state) continue;
            environments.set(environment.id, environment.state);
            const attributes = { environment: environment.id, state: environment.state, ...(environment.error ? { error: scrubMessage(environment.error) } : {}) };
            if (environment.state === 'failed' || environment.state === 'disconnected' || environment.state === 'unresponsive') Sentry.logger.warn(`bridge ${environment.state}`, attributes);
            else Sentry.logger.info(`bridge ${environment.state}`, attributes);
          }
        }),
      );
    }),
  );
  return () => {
    for (const stop of stops) stop();
  };
}
