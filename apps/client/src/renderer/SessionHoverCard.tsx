import { useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type MouseEvent, type RefObject } from 'react';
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

export function useHoverCard(scroller: RefObject<HTMLElement | null>) {
  const [card, setCard] = useState<HoverCard>();
  const opening = useRef<ReturnType<typeof setTimeout>>(undefined);
  const leftAt = useRef(-Infinity);
  const close = () => {
    clearTimeout(opening.current);
    setCard(undefined);
  };
  const open = (sessionId: number, anchor: HTMLElement) => {
    clearTimeout(opening.current);
    if (!document.querySelector('[aria-modal="true"], .popover')) setCard({ sessionId, anchor, scrolledTo: scroller.current?.scrollTop });
  };
  useEffect(() => () => clearTimeout(opening.current), []);
  useLayoutEffect(() => {
    if (card && !card.anchor.isConnected) setCard(undefined);
  });
  useEffect(() => {
    if (!card) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setCard(undefined);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [card]);
  return {
    card,
    close,
    onScroll: () => {
      if (card && card.scrolledTo !== scroller.current?.scrollTop) close();
    },
    openers: (sessionId: number) => {
      const leave = () => {
        if (card?.sessionId === sessionId) close();
      };
      return {
        onMouseEnter: ({ currentTarget }: MouseEvent<HTMLElement>) => {
          clearTimeout(opening.current);
          if (card || Date.now() - leftAt.current < NEXT_AT_ONCE_WITHIN) open(sessionId, currentTarget);
          else opening.current = setTimeout(() => open(sessionId, currentTarget), OPEN_DELAY);
        },
        onMouseLeave: () => {
          clearTimeout(opening.current);
          if (card?.sessionId === sessionId) leftAt.current = Date.now();
          leave();
        },
        onFocus: ({ currentTarget }: FocusEvent<HTMLElement>) => {
          if (currentTarget.matches(':focus-visible')) open(sessionId, currentTarget);
        },
        onBlur: leave,
      };
    },
  };
}

export function SessionHoverCard({ anchor, ...content }: { anchor: HTMLElement } & Omit<SessionCardContentProps, 'now' | 'nested' | 'withProjectAndBranch'>) {
  const now = useNow();
  const card = useRef<HTMLDivElement>(null);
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
