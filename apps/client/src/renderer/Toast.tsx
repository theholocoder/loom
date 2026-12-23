import { OctagonX, Undo2, X } from 'lucide-react';
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ErrorText } from './ErrorText';
import { useCoversPage } from './page-cover';
import { shortcutLabel, useBindings } from './shortcuts';

export const TOAST_MS = 8000;

export interface ToastContent {
  message: string;
  undo?: () => Promise<unknown>;
  action?: { label: string; run: () => void };
  failed?: boolean;
  background?: boolean;
}

interface Toaster {
  show: (toast: ToastContent) => void;
  undo: () => boolean;
}

const ToastContext = createContext<Toaster>({ show: () => {}, undo: () => false });

export function useToast(): Toaster {
  return useContext(ToastContext);
}

export function ToastHost({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<ToastContent & { key: number; returnFocus: HTMLElement | null }>();
  const [held, setHeld] = useState({ pointer: false, focus: false });
  const element = useRef<HTMLDivElement>(null);
  useCoversPage(element, { when: !!toast });
  const shown = useRef(toast);
  shown.current = toast;
  const next = useRef(0);
  const undoable = useRef<ToastContent[]>([]);
  const waiting = useRef<ToastContent[]>([]);
  const toaster = useMemo<Toaster & { close: () => void }>(() => {
    const display = (content: ToastContent) => {
      const focused = document.activeElement instanceof HTMLElement && !element.current?.contains(document.activeElement) ? document.activeElement : (shown.current?.returnFocus ?? null);
      setHeld({ pointer: false, focus: false });
      const toast = { ...content, key: next.current++, returnFocus: focused };
      shown.current = toast;
      setToast(toast);
    };
    const show = (content: ToastContent) => {
      if (content.background && (shown.current?.undo || shown.current?.failed || shown.current?.background)) return void waiting.current.push(content);
      if (content.undo) undoable.current.push(content);
      else undoable.current = [];
      display(content);
    };
    const hide = () => {
      // Closing under the focus, it goes back where it was, rather than to the page, where keys would run shortcuts.
      if (element.current?.contains(document.activeElement) && shown.current?.returnFocus?.isConnected) shown.current.returnFocus.focus();
      shown.current = undefined;
      const next = waiting.current.shift();
      if (next) display(next);
      else setToast(undefined);
    };
    const close = () => {
      undoable.current = [];
      hide();
    };
    const undo = () => {
      const taken = shown.current;
      if (!taken?.undo) return false;
      undoable.current = undoable.current.filter((content) => content.undo !== taken.undo);
      const before = undoable.current.at(-1);
      if (before) display(before);
      else hide();
      taken.undo().catch((error: unknown) => show({ message: `Couldn’t undo: ${(error as Error).message}` }));
      return true;
    };
    return { show, undo, close };
  }, []);
  const holding = held.pointer || held.focus;
  const undoBinding = useBindings().undo;
  const undoKeys = undoBinding && shortcutLabel(undoBinding);
  useEffect(() => {
    if (!toast || holding || toast.failed) return;
    const timer = setTimeout(toaster.close, TOAST_MS);
    return () => clearTimeout(timer);
  }, [toast?.key, holding]);
  return (
    <ToastContext.Provider value={toaster}>
      {children}
      {/* Always there, so that screen readers hear what is put in it. */}
      <div ref={element} className="toast-region" role="status" aria-live="polite">
        {toast && (
          <div
            key={toast.key}
            className={toast.failed ? 'toast failed' : 'toast'}
            role="group"
            aria-label={toast.failed ? 'What went wrong' : 'What was done'}
            onMouseEnter={() => setHeld((h) => ({ ...h, pointer: true }))}
            onMouseLeave={() => setHeld((h) => ({ ...h, pointer: false }))}
            onFocus={(event) => {
              const left = event.relatedTarget;
              if (shown.current && left instanceof HTMLElement && !event.currentTarget.contains(left)) shown.current.returnFocus = left;
              setHeld((h) => ({ ...h, focus: true }));
            }}
            onBlur={(event) => !event.currentTarget.contains(event.relatedTarget as Node | null) && setHeld((h) => ({ ...h, focus: false }))}
          >
            {toast.failed && <OctagonX className="sm" />}
            <div className="grow" role={toast.failed ? 'alert' : undefined}>
              <ErrorText text={toast.message} />
            </div>
            {toast.action && <ToastAction action={toast.action} close={toaster.close} />}
            {toast.undo && (
              <button type="button" className="link" title={undoKeys ? `Undo (${undoKeys})` : 'Undo'} onClick={toaster.undo}>
                <Undo2 className="sm" />
                Undo
              </button>
            )}
            <button type="button" className="icon-btn sm" title="Dismiss" aria-label="Dismiss" onClick={toaster.close}>
              <X className="sm" />
            </button>
          </div>
        )}
      </div>
    </ToastContext.Provider>
  );
}

function ToastAction({ action: { label, run }, close }: { action: NonNullable<ToastContent['action']>; close: () => void }) {
  return (
    <button
      type="button"
      className="link"
      onClick={() => {
        run();
        close();
      }}
    >
      {label}
    </button>
  );
}
