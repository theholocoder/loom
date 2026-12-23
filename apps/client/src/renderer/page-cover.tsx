import { useLayoutEffect, useRef, type HTMLAttributes, type RefObject } from 'react';
import type { Rect } from '../shared/browser';

type Reach = 'under' | 'outside' | 'everywhere';

interface Cover {
  element: RefObject<HTMLElement | null>;
  reach: Reach;
}

const covers = new Set<Cover>();

export function useCoversPage(element: RefObject<HTMLElement | null>, { reach = 'under', when = true }: { reach?: Reach; when?: boolean } = {}): void {
  useLayoutEffect(() => {
    if (!when) return;
    const cover: Cover = { element, reach };
    covers.add(cover);
    return () => void covers.delete(cover);
  }, [element, reach, when]);
}

export function isCovered(page: HTMLElement, at: Rect): boolean {
  return [...covers].some(({ element: { current: cover }, reach }) => {
    if (reach === 'everywhere') return true;
    if (!cover || cover.contains(page)) return false;
    if (reach === 'outside') return true;
    const over = cover.getBoundingClientRect();
    return over.left < at.x + at.width && over.right > at.x && over.top < at.y + at.height && over.bottom > at.y;
  });
}

export function Scrim({ className = 'scrim', ...props }: HTMLAttributes<HTMLDivElement>) {
  const scrim = useRef<HTMLDivElement>(null);
  useCoversPage(scrim);
  return <div ref={scrim} className={className} {...props} />;
}
