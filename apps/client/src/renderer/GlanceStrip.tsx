import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type MouseEventHandler, type ReactNode, type RefObject } from 'react';
import { Popover } from './Popover';

const FOLDED_FIRST_TO_LAST = ['schedule', 'issue', 'branch', 'commands', 'servers', 'usage', 'subagents', 'sessions', 'changes', 'merge-request', 'reviews', 'checks'] as const;
export type GlanceChipId = (typeof FOLDED_FIRST_TO_LAST)[number];

interface GlanceFit {
  compact: boolean;
  folded: readonly GlanceChipId[];
}

const ALL_FIT: GlanceFit = { compact: false, folded: [] };

interface GlancePlace {
  inMore: boolean;
  folded: readonly GlanceChipId[];
  more?: RefObject<HTMLButtonElement | null>;
}

const GlancePlaceContext = createContext<GlancePlace>({ inMore: false, folded: [] });

export function GlanceChip({ id, quiet = false, onContextMenu, children }: { id: GlanceChipId; quiet?: boolean; onContextMenu?: MouseEventHandler; children: ReactNode }) {
  const { inMore, folded } = useContext(GlancePlaceContext);
  const isFolded = folded.includes(id);
  if (inMore && !isFolded) return null;
  return (
    <span className={['g-chip', quiet && 'quiet', isFolded && !inMore && 'folded'].filter(Boolean).join(' ')} data-chip={id} onContextMenu={onContextMenu}>
      {children}
    </span>
  );
}

export function useChipAnchor(id: GlanceChipId, trigger: RefObject<HTMLButtonElement | null>): RefObject<HTMLButtonElement | null> {
  const { folded, more } = useContext(GlancePlaceContext);
  return more && folded.includes(id) ? more : trigger;
}

export function GlanceStrip({ moreOpen, onMoreOpen, onContextMenu, children }: { moreOpen: boolean; onMoreOpen: (open: boolean) => void; onContextMenu: MouseEventHandler; children: ReactNode }) {
  const strip = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const { compact, folded } = useGlanceFit(strip, row);
  const count = folded.length;
  const listed = moreOpen && count > 0;

  useLayoutEffect(() => {
    const focused = document.activeElement;
    if (!(focused instanceof HTMLElement) || !row.current?.contains(focused) || focused.closest('.popover')) return;
    if (focused.closest('.g-chip.folded')) more.current?.focus();
    else if (focused === more.current && count === 0) row.current.querySelector<HTMLElement>('.g-chip > button')?.focus();
  }, [folded]);
  useEffect(() => {
    if (moreOpen && count === 0) onMoreOpen(false);
  }, [moreOpen, count, onMoreOpen]);
  useEffect(() => {
    if (listed) (list.current?.querySelector('button') ?? list.current)?.focus();
  }, [listed]);

  const label = `+${count} more`;
  return (
    <div ref={strip} className="glance" onContextMenu={onContextMenu}>
      <div ref={row} className={compact ? 'glance-row compact' : 'glance-row'} role="group" aria-label="Session at a glance">
        <GlancePlaceContext.Provider value={{ inMore: false, folded, more }}>{children}</GlancePlaceContext.Provider>
        <span className="g-chip quiet more" hidden={count === 0}>
          <button ref={more} type="button" title={label} aria-label={label} aria-haspopup="dialog" aria-expanded={listed} onClick={() => onMoreOpen(!moreOpen)}>
            +{count}
          </button>
          {listed && (
            <Popover anchor={more} role="dialog" label="More at a glance" className="glance-more" onClose={() => onMoreOpen(false)}>
              <div
                ref={list}
                tabIndex={-1}
                onClick={(event) => {
                  if (!(event.target as Element).closest('button')) return;
                  more.current?.focus();
                  onMoreOpen(false);
                }}
              >
                <GlancePlaceContext.Provider value={{ inMore: true, folded }}>{children}</GlancePlaceContext.Provider>
              </div>
            </Popover>
          )}
        </span>
      </div>
    </div>
  );
}

function useGlanceFit(strip: RefObject<HTMLDivElement | null>, row: RefObject<HTMLDivElement | null>): GlanceFit {
  const [fit, setFit] = useState(ALL_FIT);
  const measure = useCallback(() => {
    if (!strip.current || !row.current) return;
    const next = measuredFit(strip.current, row.current);
    setFit((prev) => (prev.compact === next.compact && prev.folded.join() === next.folded.join() ? prev : next));
  }, [strip, row]);
  useLayoutEffect(measure);
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined' || !strip.current || !row.current) return;
    const sizes = new ResizeObserver(measure);
    sizes.observe(strip.current);
    sizes.observe(row.current);
    const chips = new MutationObserver(measure);
    chips.observe(row.current, { childList: true });
    return () => {
      sizes.disconnect();
      chips.disconnect();
    };
  }, [strip, row, measure]);
  return fit;
}

function measuredFit(strip: HTMLElement, row: HTMLElement): GlanceFit {
  const { paddingLeft, paddingRight } = getComputedStyle(strip);
  const room = strip.clientWidth - pixels(paddingLeft) - pixels(paddingRight);
  const gap = pixels(getComputedStyle(row).columnGap);
  const chips = [...row.querySelectorAll<HTMLElement>(':scope > [data-chip]')];
  const more = row.querySelector<HTMLElement>(':scope > .more')!;
  const elements = [row, more, ...chips];
  const before = { classNames: elements.map((element) => element.className), moreHidden: more.hidden };
  const widthOf = (element: HTMLElement) => element.getBoundingClientRect().width + gap;
  const total = (widths: number[]) => widths.reduce((sum, width) => sum + width, -gap);

  for (const chip of chips) chip.classList.remove('folded');
  row.classList.remove('compact');
  const fitsWhole = total(chips.map(widthOf)) <= room;
  row.classList.add('compact');
  more.hidden = false;
  const widths = new Map(chips.map((chip) => [chip.dataset.chip as GlanceChipId, widthOf(chip)]));
  const moreWidth = widthOf(more);
  elements.forEach((element, at) => (element.className = before.classNames[at]!));
  more.hidden = before.moreHidden;

  if (fitsWhole) return ALL_FIT;
  let taken = total([...widths.values()]);
  if (taken <= room) return { compact: true, folded: [] };
  taken += moreWidth;
  const folded: GlanceChipId[] = [];
  for (const id of FOLDED_FIRST_TO_LAST) {
    if (taken <= room || folded.length === widths.size - 1) break;
    const width = widths.get(id);
    if (width === undefined) continue;
    folded.push(id);
    taken -= width;
  }
  return { compact: true, folded };
}

function pixels(length: string): number {
  return parseFloat(length) || 0;
}
