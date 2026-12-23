import { useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type MouseEvent, type RefObject } from 'react';
import { isUnderOverlay } from './modal-focus';
import { useCoversPage } from './page-cover';
import { useNow } from './now';
import { SessionCardContent, sessionCardClass, type SessionCardContentProps } from './SessionCardContent';

const OPEN_DELAY = 350;
const NEXT_AT_ONCE_WITHIN = 300;
const GAP = 6;
const MARGIN = 8;

interface HoverCard {
  sessionId: number;
  anchor: HTMLElement;
  scrolledTo: number | undefined;
}

export interface HoverCardOpeners {
  onMouseMove: (event: MouseEvent<HTMLElement>) => void;
  onMouseLeave: () => void;
  onFocus: (event: FocusEvent<HTMLElement>) => void;
  onBlur: () => void;
}

export function useHoverCard(scroller: RefObject<HTMLElement | null>) {
  const [card, setCard] = useState<HoverCard>();
  const latest = useRef<HoverCard>(undefined);
  const opening = useRef<ReturnType<typeof setTimeout>>(undefined);
  const pointed = useRef<HTMLElement>(undefined);
  const leftAt = useRef(-Infinity);
  const show = (next: HoverCard | undefined) => {
    clearTimeout(opening.current);
    latest.current = next;
    setCard(next);
  };
  const close = () => show(undefined);
  const open = (sessionId: number, anchor: HTMLElement) => {
    if (!isUnderOverlay()) show({ sessionId, anchor, scrolledTo: scroller.current?.scrollTop });
  };
  useEffect(() => () => clearTimeout(opening.current), []);
  useLayoutEffect(() => {
    if (card && !card.anchor.isConnected) close();
  });
  useEffect(() => {
    if (!card) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      close();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [card]);
  return {
    card,
    close,
    onScroll: () => {
      if (latest.current && latest.current.scrolledTo !== scroller.current?.scrollTop) close();
    },
    openers: (sessionId: number): HoverCardOpeners => ({
      onMouseMove: ({ currentTarget }) => {
        if (pointed.current === currentTarget) return;
        pointed.current = currentTarget;
        clearTimeout(opening.current);
        if (latest.current || Date.now() - leftAt.current < NEXT_AT_ONCE_WITHIN) open(sessionId, currentTarget);
        else opening.current = setTimeout(() => open(sessionId, currentTarget), OPEN_DELAY);
      },
      onMouseLeave: () => {
        pointed.current = undefined;
        clearTimeout(opening.current);
        if (latest.current?.sessionId !== sessionId) return;
        leftAt.current = Date.now();
        close();
      },
      onFocus: ({ currentTarget }) => {
        if (currentTarget.matches(':focus-visible')) open(sessionId, currentTarget);
      },
      onBlur: () => {
        if (latest.current?.sessionId === sessionId) close();
      },
    }),
  };
}

export function SessionHoverCard({ anchor, ...content }: { anchor: HTMLElement } & Omit<SessionCardContentProps, 'now' | 'nested' | 'withProjectAndBranch'>) {
  const now = useNow();
  const card = useRef<HTMLDivElement>(null);
  useCoversPage(card);
  useLayoutEffect(() => {
    const { style, offsetHeight } = card.current!;
    const { top, right } = anchor.getBoundingClientRect();
    style.left = `${right + GAP}px`;
    style.top = `${Math.max(MARGIN, Math.min(top, window.innerHeight - MARGIN - offsetHeight))}px`;
  });
  return (
    <div ref={card} role="tooltip" className={`${sessionCardClass(content.session)} session-hover-card`}>
      <div className="open">
        <SessionCardContent {...content} now={now} withProjectAndBranch />
      </div>
    </div>
  );
}
