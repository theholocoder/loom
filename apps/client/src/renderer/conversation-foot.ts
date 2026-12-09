import { useCallback, useRef, type RefCallback, type RefObject } from 'react';

const AT_FOOT_PX = 8;

export interface ConversationFoot {
  attach: RefCallback<HTMLElement>;
  onScroll: () => void;
  onWheel: (event: { deltaY: number }) => void;
  goToFoot: () => void;
}

export function useConversationFoot(chat: RefObject<HTMLElement | null>): ConversationFoot {
  const following = useRef(true);
  const lastTop = useRef(0);
  const toFoot = () => {
    const view = chat.current;
    if (view) view.scrollTop = view.scrollHeight - view.clientHeight;
  };
  const attach = useCallback((view: HTMLElement | null) => {
    chat.current = view;
    if (!view || typeof ResizeObserver === 'undefined') return;
    const sizes = new ResizeObserver(() => {
      if (following.current) toFoot();
    });
    sizes.observe(view);
    for (const part of view.children) sizes.observe(part);
    const added = new MutationObserver((changes) => {
      for (const change of changes) for (const node of change.addedNodes) if (node instanceof Element) sizes.observe(node);
    });
    added.observe(view, { childList: true });
    return () => {
      sizes.disconnect();
      added.disconnect();
      chat.current = null;
    };
  }, []);
  return {
    attach,
    onScroll: () => {
      const view = chat.current;
      if (!view) return;
      const below = view.scrollHeight - view.scrollTop - view.clientHeight;
      const wentUp = view.scrollTop < lastTop.current;
      lastTop.current = view.scrollTop;
      following.current = wentUp ? below < 1 : below <= (parseFloat(getComputedStyle(view).paddingBottom) || 0) + AT_FOOT_PX;
    },
    onWheel: ({ deltaY }) => {
      if (deltaY < 0) following.current = false;
    },
    goToFoot: () => {
      following.current = true;
      toFoot();
    },
  };
}
