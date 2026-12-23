import { useLayoutEffect, useRef, type HTMLAttributes, type RefObject } from 'react';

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

export function isCovered(page: HTMLElement): boolean {
  const at = page.getBoundingClientRect();
  return [...covers].some(({ element: { current: cover }, reach }) => {
    if (reach === 'everywhere') return true;
    if (!cover || cover.contains(page)) return false;
    if (reach === 'outside') return true;
    const over = cover.getBoundingClientRect();
    return over.left < at.right && over.right > at.left && over.top < at.bottom && over.bottom > at.top;
  });
}

export function Scrim({ className = 'scrim', ...props }: HTMLAttributes<HTMLDivElement>) {
  const scrim = useRef<HTMLDivElement>(null);
  useCoversPage(scrim);
  return <div ref={scrim} className={className} {...props} />;
}
