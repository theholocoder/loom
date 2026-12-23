import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useApi } from './api';
import { isCovered } from './page-cover';
import { PageOverlay } from './PageOverlay';

const afterPaint = (act: () => void) => requestAnimationFrame(() => requestAnimationFrame(act));

export function PageView({ sessionId, over }: { sessionId: number; over?: ReactNode }) {
  const api = useApi();
  const host = useRef<HTMLDivElement>(null);
  const [still, setStill] = useState<string>();
  const [hidden, setHidden] = useState(false);
  const hasOver = useRef(false);
  useLayoutEffect(() => {
    hasOver.current = !!over;
  }, [over]);
  useLayoutEffect(() => {
    let frame = 0;
    let placed = '';
    let coverings = 0;
    let covered = false;
    let picture: string | undefined;
    const call = (work: Promise<unknown>) => void work.catch((error: unknown) => console.warn('could not place the page:', error));
    const hide = () => call(api.invoke('browser.place', { id: sessionId, visible: false, over: false }));
    const forget = () => {
      if (picture) URL.revokeObjectURL(picture);
      picture = undefined;
    };
    const cover = async () => {
      covered = true;
      const covering = ++coverings;
      const png = await api.invoke('browser.still', { id: sessionId }).catch(() => null);
      if (covering !== coverings) return;
      if (png) {
        forget();
        setStill((picture = URL.createObjectURL(new Blob([png as Uint8Array<ArrayBuffer>], { type: 'image/png' }))));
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
      const rect = { x, y, width, height };
      if (isCovered(page, rect) !== covered) void (covered ? reveal() : cover());
      if (covered) return;
      const over = hasOver.current;
      const at = `${x} ${y} ${width} ${height} ${window.devicePixelRatio} ${over}`;
      if (at === placed) return;
      placed = at;
      call(api.invoke('browser.place', { id: sessionId, rect, visible: true, over }));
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
    <div ref={host} className="browser-page">
      {still && <img alt="" src={still} />}
      {over && !hidden && <PageOverlay>{over}</PageOverlay>}
    </div>
  );
}
