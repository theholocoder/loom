import { useCallback, useRef, type RefCallback, type RefObject } from 'react';

const AT_FOOT_PX = 8;
const KEYS_UP = new Set(['ArrowUp', 'PageUp', 'Home']);

export interface ConversationFoot {
  attach: RefCallback<HTMLElement>;
  goToFoot: () => void;
  settle: (followsFoot: boolean) => void;
}

export function useConversationFoot(chat: RefObject<HTMLElement | null>): ConversationFoot {
  const following = useRef(true);
  const lastTop = useRef(0);
  const toFoot = () => {
    const view = chat.current;
    if (!view) return;
    view.scrollTop = view.scrollHeight - view.clientHeight;
    lastTop.current = view.scrollTop;
  };
  const settle = (followsFoot: boolean) => {
    const view = chat.current;
    if (!view) return;
    lastTop.current = view.scrollTop;
    following.current = followsFoot && view.scrollHeight - view.scrollTop - view.clientHeight < 1;
  };
  const attach = useCallback((view: HTMLElement | null) => {
    chat.current = view;
    if (!view) return;
    lastTop.current = view.scrollTop;
    let holding = false;
    const stopFollowing = () => {
      following.current = false;
    };
    const hold = () => {
      holding = true;
    };
    const release = () => {
      holding = false;
    };
    const inPage = () => view.querySelector('iframe:hover') !== null || (document.activeElement instanceof HTMLIFrameElement && view.contains(document.activeElement));
    const onScroll = () => {
      if (view.scrollTop === lastTop.current) return;
      const below = view.scrollHeight - view.scrollTop - view.clientHeight;
      const wentUp = view.scrollTop < lastTop.current;
      lastTop.current = view.scrollTop;
      if (wentUp ? below < 1 : below <= (parseFloat(getComputedStyle(view).paddingBottom) || 0) + AT_FOOT_PX) following.current = true;
      else if (wentUp && (holding || inPage())) stopFollowing();
    };
    const onWheel = (event: WheelEvent) => {
      if (event.deltaY < 0) stopFollowing();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.target instanceof Element && event.target.closest('input, textarea, [contenteditable]')) return;
      if (KEYS_UP.has(event.key) || (event.key === ' ' && event.shiftKey)) stopFollowing();
    };
    view.addEventListener('scroll', onScroll);
    view.addEventListener('wheel', onWheel, { passive: true });
    view.addEventListener('keydown', onKeyDown);
    view.addEventListener('pointerdown', hold);
    view.addEventListener('touchstart', hold, { passive: true });
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
    window.addEventListener('touchend', release);
    const sizes =
      typeof ResizeObserver === 'undefined'
        ? undefined
        : new ResizeObserver(() => {
            if (following.current) toFoot();
          });
    sizes?.observe(view);
    for (const part of view.children) sizes?.observe(part);
    const added = new MutationObserver((changes) => {
      for (const change of changes) for (const node of change.addedNodes) if (node instanceof Element) sizes?.observe(node);
    });
    added.observe(view, { childList: true });
    return () => {
      view.removeEventListener('scroll', onScroll);
      view.removeEventListener('wheel', onWheel);
      view.removeEventListener('keydown', onKeyDown);
      view.removeEventListener('pointerdown', hold);
      view.removeEventListener('touchstart', hold);
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
      window.removeEventListener('touchend', release);
      sizes?.disconnect();
      added.disconnect();
      chat.current = null;
    };
  }, []);
  return {
    attach,
    goToFoot: () => {
      following.current = true;
      toFoot();
    },
    settle,
  };
}
