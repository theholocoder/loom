import { X } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';
import { isUnderOverlay } from './modal-focus';
import { useWindowLayout } from './WindowLayout';
import { Scrim } from './page-cover';

export type Page = 'projects' | 'merge-requests' | 'issues' | 'schedules' | 'dashboard' | 'settings';

const PAGE_TITLES: Record<Page, string> = { projects: 'Projects', 'merge-requests': 'My merge requests', issues: 'My issues', schedules: 'Schedules', dashboard: 'Dashboard', settings: 'Settings' };
const COMPACT: ReadonlySet<Page> = new Set(['projects', 'schedules', 'settings']);

export const PAGE_WINDOW_CLASS = 'page-window';

export function PageWindow({ page, onClose, children }: { page: Page; onClose: () => void; children: ReactNode }) {
  const { narrow } = useWindowLayout();
  const element = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!element.current?.contains(document.activeElement) && !document.activeElement?.closest('[aria-modal="true"]')) element.current?.focus();
  }, [page]);
  useEffect(() => {
    let taken = false;
    const onKeyDownFirst = (event: KeyboardEvent) => {
      taken = isUnderOverlay() || (event.target instanceof Element && !!event.target.closest('.terminal-screen'));
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || taken) return;
      event.preventDefault();
      close.current();
    };
    window.addEventListener('keydown', onKeyDownFirst, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDownFirst, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);
  const title = PAGE_TITLES[page];
  return (
    <Scrim className={narrow ? 'page-window-scrim narrow' : 'page-window-scrim'} onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div ref={element} className={COMPACT.has(page) ? `${PAGE_WINDOW_CLASS} compact` : PAGE_WINDOW_CLASS} role="dialog" aria-label={title} tabIndex={-1}>
        <button className="icon-btn page-window-close" type="button" title="Close (Esc)" aria-label={`Close ${title}`} onClick={onClose}>
          <X />
        </button>
        {children}
      </div>
    </Scrim>
  );
}
