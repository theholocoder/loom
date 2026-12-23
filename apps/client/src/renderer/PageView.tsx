import { useLayoutEffect, useRef, useState } from 'react';
import { useApi } from './api';
import { isCovered } from './page-cover';

const afterPaint = (act: () => void) => requestAnimationFrame(() => requestAnimationFrame(act));

export function PageView({ sessionId }: { sessionId: number }) {
  const api = useApi();
  const host = useRef<HTMLDivElement>(null);
  const [still, setStill] = useState<string>();
  useLayoutEffect(() => {
    let frame = 0;
    let placed = '';
    let coverings = 0;
    let covered = false;
    let picture: string | undefined;
    const call = (work: Promise<unknown>) => void work.catch((error: unknown) => console.warn('could not place the page:', error));
    const hide = () => call(api.invoke('browser.place', { id: sessionId, visible: false }));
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
      afterPaint(() => covering === coverings && hide());
    };
    const reveal = () => {
      covered = false;
      const revealing = ++coverings;
      placed = '';
      afterPaint(() => revealing === coverings && setStill(undefined));
    };
    const follow = () => {
      frame = requestAnimationFrame(follow);
      const page = host.current;
      if (!page) return;
      if (isCovered(page) !== covered) void (covered ? reveal() : cover());
      if (covered) return;
      const { x, y, width, height } = page.getBoundingClientRect();
      const at = `${x} ${y} ${width} ${height} ${window.devicePixelRatio}`;
      if (at === placed) return;
      placed = at;
      call(api.invoke('browser.place', { id: sessionId, rect: { x, y, width, height }, visible: true }));
    };
    follow();
    return () => {
      cancelAnimationFrame(frame);
      coverings++;
      setStill(undefined);
      forget();
      hide();
    };
  }, [api, sessionId]);
  return (
    <div ref={host} className="browser-page">
      {still && <img alt="" src={still} />}
    </div>
  );
}
