import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { TranscriptItem } from '../shared/api';
import { useConversationFoot, type ConversationFoot } from './conversation-foot';

export const TURNS_PER_PAGE = 10;

export interface ConversationTail {
  shown: TranscriptItem[];
  hasEarlier: boolean;
  showEarlier: () => void;
  showTurn: (itemId: number) => void;
  showStart: () => void;
  backToLatest: () => void;
  foot: ConversationFoot;
}

export function useConversationTail(items: TranscriptItem[], conversation: RefObject<HTMLElement | null>): ConversationTail {
  const [from, setFrom] = useState<number>();
  const foot = useConversationFoot(conversation);
  const afterShowing = useRef<() => void>(undefined);
  useLayoutEffect(() => {
    afterShowing.current?.();
    afterShowing.current = undefined;
  }, [from]);

  const starts = turnStarts(items);
  const firstShownAt =
    from !== undefined ? Math.max(items.findIndex((item) => item.id >= from), 0) : starts.length > TURNS_PER_PAGE ? starts.at(-TURNS_PER_PAGE)! : 0;
  const shown = items.slice(firstShownAt);
  const isInLastTurn = (itemId: number) => starts.length === 0 || itemId >= items[starts.at(-1)!]!.id;
  const messages = () => [...(conversation.current?.querySelectorAll<HTMLElement>('[data-item-id]') ?? [])];
  const scrollToTurn = (itemId: number) => {
    const all = messages();
    const target = all.filter((m) => Number(m.dataset.itemId) <= itemId).at(-1) ?? all[0];
    target?.scrollIntoView?.({ block: 'start' });
    foot.settle(isInLastTurn(itemId));
  };
  const scrollToStart = () => {
    if (conversation.current) conversation.current.scrollTop = 0;
    foot.settle(starts.length <= 1);
  };
  const showFrom = (at: number, then: () => void) => {
    afterShowing.current = then;
    setFrom(items[at]!.id);
  };

  return {
    shown,
    hasEarlier: shown.length < items.length,
    showEarlier: () => {
      const earlierStarts = starts.filter((at) => at < firstShownAt);
      const reading = messages()[0];
      const top = reading?.getBoundingClientRect().top;
      showFrom(earlierStarts.at(-TURNS_PER_PAGE) ?? 0, () => {
        const chat = conversation.current;
        if (chat && reading && top !== undefined) chat.scrollTop += reading.getBoundingClientRect().top - top;
      });
    },
    showTurn: (itemId) => {
      const turnAt = starts.findLast((at) => items[at]!.id <= itemId) ?? 0;
      const staysShown = from !== undefined || isInLastTurn(itemId);
      if (turnAt >= firstShownAt && staysShown) scrollToTurn(itemId);
      else showFrom(Math.min(turnAt, firstShownAt), () => scrollToTurn(itemId));
    },
    showStart: () => {
      if (firstShownAt === 0 && (from !== undefined || starts.length <= 1)) scrollToStart();
      else showFrom(0, scrollToStart);
    },
    backToLatest: () => {
      if (from === undefined) return foot.goToFoot();
      afterShowing.current = foot.goToFoot;
      setFrom(undefined);
    },
    foot,
  };
}

function turnStarts(items: TranscriptItem[]): number[] {
  return items.flatMap((item, at) => (item.kind === 'user' ? [at] : []));
}
