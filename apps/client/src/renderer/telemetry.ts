import * as Sentry from '@sentry/electron/renderer';
import { eventToSend } from '../shared/reports';
import { scrubBreadcrumb, scrubEvent, scrubLog } from '../shared/scrub';
import { messageFreeStacksIntegration } from '../shared/stacks';
import type { RendererTelemetry } from '../shared/telemetry';

declare global {
  interface Window {
    loomTelemetry?: RendererTelemetry;
  }
}

const APP_ROOT_FROM_PAGE = '../../';

const DROPPED_INTEGRATIONS = new Set(['Breadcrumbs', 'HttpContext']);

export function startTelemetry(): void {
  const options = window.loomTelemetry;
  if (!options) return;
  const { machine } = options;
  Sentry.init({
    tracesSampleRate: options.tracesSampleRate,
    dataCollection: { userInfo: false, cookies: false, httpHeaders: false, httpBodies: [], urlQueryParams: false, stackFrameVariables: false },
    integrations: (defaults) => [
      ...defaults.filter((integration) => !DROPPED_INTEGRATIONS.has(integration.name)),
      messageFreeStacksIntegration(),
      Sentry.rewriteFramesIntegration({ root: new URL(APP_ROOT_FROM_PAGE, window.location.href).href }),
      Sentry.browserTracingIntegration({ instrumentNavigation: false, traceFetch: false, traceXHR: false, enableInp: false, enableLongTask: false, enableLongAnimationFrame: false }),
      Sentry.captureConsoleIntegration({ levels: ['error'] }),
      Sentry.consoleLoggingIntegration({ levels: ['warn', 'error'] }),
    ],
    beforeSend: (event, hint) => eventToSend(event, hint, machine),
    beforeSendSpan: (span) => scrubEvent(span, machine),
    beforeBreadcrumb: (crumb) => scrubBreadcrumb(crumb, machine),
    beforeSendLog: (log) => scrubLog(log, machine),
  });
}
