import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { fitted, type PageSize, type Rect } from '../shared/browser';
import { useApi } from './api';
import { isCovered } from './page-cover';
import { PageOverlay } from './PageOverlay';

const afterPaint = (act: () => void) => requestAnimationFrame(() => requestAnimationFrame(act));

const CORNER = { width: 44, height: 44, fromEdge: 14 };

const cornerOf = ({ x, y, width }: Rect): Rect => ({ x: x + width - CORNER.width - CORNER.fromEdge, y, width: CORNER.width, height: CORNER.height });

export type Reach = 'page' | 'corner';

export function PageView({ sessionId, size, over, reach = 'page' }: { sessionId: number; size?: PageSize; over?: ReactNode; reach?: Reach }) {
  const api = useApi();
  const host = useRef<HTMLDivElement>(null);
  const picture = useRef<HTMLImageElement>(null);
  const [still, setStill] = useState<string>();
  const [hidden, setHidden] = useState(false);
  const shown = useRef<{ size?: PageSize; reach?: Reach }>({});
  useLayoutEffect(() => {
    shown.current = { size, ...(over && { reach }) };
  }, [size, over, reach]);
  useLayoutEffect(() => {
    let frame = 0;
    let placed = '';
    let coverings = 0;
    let covered = false;
    let url: string | undefined;
    const call = (work: Promise<unknown>) => void work.catch((error: unknown) => console.warn('could not place the page:', error));
    const hide = () => call(api.invoke('browser.place', { id: sessionId, visible: false }));
    const forget = () => {
      if (url) URL.revokeObjectURL(url);
      url = undefined;
    };
    const cover = async () => {
      covered = true;
      const covering = ++coverings;
      const png = await api.invoke('browser.still', { id: sessionId }).catch(() => null);
      if (covering !== coverings) return;
      if (png) {
        forget();
        setStill((url = URL.createObjectURL(new Blob([png as Uint8Array<ArrayBuffer>], { type: 'image/png' }))));
      }
      afterPaint(() => {
        if (covering !== coverings) return;
        hide();
        setHidden(true);
      });
    };
    const reveal = () => {
      covered = false;
      const revealing = ++coverings;
      placed = '';
      setHidden(false);
      afterPaint(() => revealing === coverings && setStill(undefined));
    };
    const follow = () => {
      frame = requestAnimationFrame(follow);
      const page = host.current;
      if (!page) return;
      const { x, y, width, height } = page.getBoundingClientRect();
      const room = { x, y, width, height };
      const { size, reach } = shown.current;
      const rect = size ? fitted(size, room) : room;
      if (picture.current) Object.assign(picture.current.style, { left: `${rect.x - x}px`, top: `${rect.y - y}px`, width: `${rect.width}px`, height: `${rect.height}px` });
      if (isCovered(page, room) !== covered) void (covered ? reveal() : cover());
      if (covered) return;
      const at = `${rect.x} ${rect.y} ${rect.width} ${rect.height} ${window.devicePixelRatio} ${reach}`;
      if (at === placed) return;
      placed = at;
      call(api.invoke('browser.place', { id: sessionId, rect, visible: true, ...(reach && { over: reach === 'page' ? rect : cornerOf(rect) }) }));
    };
    follow();
    return () => {
      cancelAnimationFrame(frame);
      coverings++;
      setStill(undefined);
      setHidden(false);
      forget();
      hide();
    };
  }, [api, sessionId]);
  return (
    <div ref={host} className={size ? 'browser-page sized' : 'browser-page'}>
      {still && <img ref={picture} alt="" src={still} />}
      {over && !hidden && <PageOverlay>{over}</PageOverlay>}
    </div>
  );
}
