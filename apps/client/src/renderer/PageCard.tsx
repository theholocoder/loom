import { Check, Copy, ExternalLink, Maximize2, TriangleAlert, X } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { TranscriptItem } from '../shared/api';
import { isWebLink } from '../shared/links';
import { MAX_PAGE_HEIGHT, PAGE_SANDBOX, pageUrl, readPageReport, type PageReport } from '../shared/pages';
import { useApi } from './api';
import { usePageTheme } from './page-theme';
import { matchesShortcut, SHORTCUTS, useBindings, type Bindings, type ShortcutEntry } from './shortcuts';
import { Scrim } from './page-cover';

const FIRST_HEIGHT = 320;
const MIN_HEIGHT = 40;
const TRANSIENT_ACTIVATION_MS = 5000;

type PageItem = Extract<TranscriptItem, { kind: 'html' }>;

export function PageCard({ sessionId, item, onOpenLink }: { sessionId: number; item: PageItem; onOpenLink: (url: string) => void }) {
  const card = useRef<HTMLElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const open = useRef<HTMLButtonElement>(null);
  const [room, setRoom] = useState<number>();
  const [link, setLink] = useState<string>();
  const large = room !== undefined;
  const closeLarge = () => setRoom(undefined);

  useLayoutEffect(() => {
    const element = card.current;
    if (!large || !element) return;
    element.setAttribute('popover', 'manual');
    element.showPopover?.();
    close.current?.focus();
    return () => {
      element.hidePopover?.();
      element.removeAttribute('popover');
    };
  }, [large]);
  useEffect(() => (large ? () => open.current?.focus() : undefined), [large]);
  useEffect(() => {
    if (!large || link) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      closeLarge();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [large, link]);

  const linkDialog = link && (
    <LinkDialog
      url={link}
      onOpen={() => {
        setLink(undefined);
        onOpenLink(link);
      }}
      onCancel={() => setLink(undefined)}
    />
  );
  const copySource = item.source && <CopySource sessionId={sessionId} itemId={item.id} />;
  return (
    <div className="page-slot" style={{ minHeight: room }}>
      <section ref={card} className={large ? 'page-card large' : 'page-card'} aria-label={item.title} {...(large ? { role: 'dialog', 'aria-modal': true } : {})}>
        {large && (
          <header className="page-head">
            <span className="grow ellipsis" title={item.title}>
              {item.title}
            </span>
            {copySource}
            <button ref={close} className="icon-btn sm" type="button" aria-label="Close" title="Close (Esc)" onClick={closeLarge}>
              <X className="sm" />
            </button>
          </header>
        )}
        {item.page ? (
          <PageFrame title={item.title} src={pageUrl({ sessionId, itemId: item.id, key: item.key })} large={large} onLink={(url) => setLink((asked) => asked ?? url)} onEscape={closeLarge} />
        ) : (
          <p className="page-state">{item.error ?? 'Preparing the page…'}</p>
        )}
        {!large && (
          <div className="msg-actions">
            {copySource}
            {item.page && (
              <button ref={open} className="icon-btn sm" type="button" aria-label="Open large" title="Open large" onClick={() => setRoom(card.current?.offsetHeight ?? 0)}>
                <Maximize2 className="sm" />
              </button>
            )}
            <span className="ellipsis" title={item.title}>
              {item.title}
            </span>
          </div>
        )}
        {large && linkDialog}
      </section>
      {!large && linkDialog && createPortal(linkDialog, document.body)}
    </div>
  );
}

function PageFrame({ title, src, large, onLink, onEscape }: { title: string; src: string; large: boolean; onLink: (url: string) => void; onEscape: () => void }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(FIRST_HEIGHT);
  const bindings = useBindings();
  const theme = usePageTheme();
  const [firstTheme] = useState(theme);
  const sendTheme = () => frame.current?.contentWindow?.postMessage({ loomTheme: theme }, '*');
  useEffect(sendTheme, [theme]);

  const onReport = (report: PageReport) => {
    if (report.loom === 'ready') return sendTheme();
    if (report.loom === 'height') {
      if (!large) setHeight(Math.min(MAX_PAGE_HEIGHT, Math.max(MIN_HEIGHT, report.height)));
      return;
    }
    if (document.activeElement !== frame.current) return;
    if (report.loom === 'key' && report.key === 'Escape') return onEscape();
    if (!navigator.userActivation.isActive || typingInLoom()) return;
    if (report.loom === 'link') {
      if (isWebLink(report.url)) onLink(new URL(report.url).href);
      return;
    }
    const { loom: _loom, ...keys } = report;
    const event = new KeyboardEvent('keydown', { ...keys, bubbles: true, cancelable: true });
    if (isPageShortcut(event, bindings)) frame.current?.dispatchEvent(event);
  };
  const latest = useRef(onReport);
  latest.current = onReport;
  const typingInLoom = useTypingInLoom();
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!event.source || event.source !== frame.current?.contentWindow) return;
      const report = readPageReport(event.data);
      if (report) latest.current(report);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);
  return <iframe ref={frame} title={title} src={src} name={firstTheme} sandbox={PAGE_SANDBOX} referrerPolicy="no-referrer" loading="lazy" style={large ? undefined : { height }} />;
}

function useTypingInLoom(): () => boolean {
  const last = useRef({ key: -Infinity, pointer: -Infinity });
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isTrusted && event.key !== 'Tab') last.current.key = event.timeStamp;
    };
    const onPointer = (event: PointerEvent) => {
      if (event.isTrusted) last.current.pointer = event.timeStamp;
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('pointermove', onPointer, true);
    window.addEventListener('pointerdown', onPointer, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('pointermove', onPointer, true);
      window.removeEventListener('pointerdown', onPointer, true);
    };
  }, []);
  return () => last.current.key > last.current.pointer && performance.now() - last.current.key < TRANSIENT_ACTIVATION_MS;
}

function isPageShortcut(event: KeyboardEvent, bindings: Bindings): boolean {
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return false;
  if (!event.shiftKey && /^Digit[1-9]$/.test(event.code)) return true;
  return (Object.keys(SHORTCUTS) as Array<keyof Bindings>).some((name) => {
    const entry: ShortcutEntry = SHORTCUTS[name];
    return !entry.composer && !entry.outsideTextFields && !!bindings[name]?.ctrl && matchesShortcut(bindings[name], event);
  });
}

function CopySource({ sessionId, itemId }: { sessionId: number; itemId: number }) {
  const api = useApi();
  const [outcome, setOutcome] = useState<'copied' | 'failed'>();
  useEffect(() => {
    if (!outcome) return;
    const timer = setTimeout(() => setOutcome(undefined), 1500);
    return () => clearTimeout(timer);
  }, [outcome]);
  const copy = () =>
    void api
      .invoke('sessions.pageSource', { id: sessionId, itemId })
      .then((source) => navigator.clipboard.writeText(source))
      .then(
        () => setOutcome('copied'),
        () => setOutcome('failed'),
      );
  const Icon = outcome === 'copied' ? Check : outcome === 'failed' ? TriangleAlert : Copy;
  const label = outcome === 'copied' ? 'Copied' : outcome === 'failed' ? 'Copy failed' : 'Copy source';
  return (
    <button className="icon-btn sm" type="button" aria-label={label} title={label} onClick={copy}>
      <Icon className="sm" />
    </button>
  );
}

function LinkDialog({ url, onOpen, onCancel }: { url: string; onOpen: () => void; onCancel: () => void }) {
  const ids = useId();
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => cancel.current?.focus(), []);
  return (
    <Scrim
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        onCancel();
      }}
    >
      <div className="card modal" role="alertdialog" aria-modal="true" aria-labelledby={`${ids}-title`} aria-describedby={`${ids}-url`}>
        <div className="card-head">
          <ExternalLink className="sm" />
          <h3 id={`${ids}-title`}>Open this link in your browser?</h3>
        </div>
        <p id={`${ids}-url`} className="tech page-link">
          {url}
        </p>
        <div className="row modal-actions">
          <button ref={cancel} type="button" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="primary" onClick={onOpen}>
            Open link
          </button>
        </div>
      </div>
    </Scrim>
  );
}
