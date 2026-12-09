import { protocol, session, type BrowserWindow } from 'electron';
import type { LoomApi } from '../shared/api';
import { PAGE_SANDBOX, PAGE_SCHEME, pageAddress } from '../shared/pages';
import { isPrivateHost } from './private-hosts';

const PAGE_POLICY = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' https: blob:",
  "style-src 'unsafe-inline' https:",
  'img-src https: data: blob:',
  'font-src https: data:',
  'media-src https: data: blob:',
  'connect-src https: data: blob:',
  'worker-src blob:',
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  `sandbox ${PAGE_SANDBOX}`,
].join('; ');

export const PAGES_BLINK_FEATURES = 'BlockingFocusWithoutUserActivation';

export function registerPageScheme(): void {
  protocol.registerSchemesAsPrivileged([{ scheme: PAGE_SCHEME, privileges: { standard: true, secure: true } }]);
}

export function servePages(api: LoomApi): void {
  protocol.handle(PAGE_SCHEME, async ({ url }) => {
    const address = pageAddress(url);
    const page = address && (await api.invoke('sessions.page', { id: address.sessionId, itemId: address.itemId, key: address.key }).catch(() => null));
    if (!page) return new Response(null, { status: 404 });
    return new Response(page, {
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': PAGE_POLICY,
        'referrer-policy': 'no-referrer',
        'x-content-type-options': 'nosniff',
        'cache-control': 'no-store',
      },
    });
  });

  const devServer = process.env.ELECTRON_RENDERER_URL && new URL(process.env.ELECTRON_RENDERER_URL).host;
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, ({ url }, respond) => {
    const { host, hostname } = new URL(url);
    respond({ cancel: host !== devServer && isPrivateHost(hostname) });
  });

  session.defaultSession.setPermissionRequestHandler((_contents, _permission, decide, { isMainFrame }) => decide(isMainFrame));
  session.defaultSession.setPermissionCheckHandler((_contents, _permission, _origin, { isMainFrame }) => isMainFrame);
}

export function confinePages(window: BrowserWindow): void {
  window.webContents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
}
