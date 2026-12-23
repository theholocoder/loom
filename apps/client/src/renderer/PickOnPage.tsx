import { SquareDashedMousePointer } from 'lucide-react';
import { useEffect, useRef, useState, type PointerEvent } from 'react';
import type { PickedElement, Point, PointedElement } from '../shared/browser';
import { useApi } from './api';

const ROOM_FOR_TAG = 24;

export function PickTool({ onPick, onOver }: { onPick: () => void; onOver?: (over: boolean) => void }) {
  return (
    <div className="browser-tools" onPointerEnter={() => onOver?.(true)} onPointerLeave={() => onOver?.(false)}>
      <button className="icon-btn sm" type="button" title="Pick an element for the agent" aria-label="Pick an element for the agent" onClick={onPick}>
        <SquareDashedMousePointer />
      </button>
    </div>
  );
}

export function PickOnPage({ sessionId, onPick, onScroll }: { sessionId: number; onPick: (pick: Promise<PickedElement | null>) => void; onScroll: (at: Point, by: Point) => Promise<void> }) {
  const api = useApi();
  const [pointed, setPointed] = useState<PointedElement | null>(null);
  const at = useRef<Point>(undefined);
  const looking = useRef(false);
  const look = async () => {
    if (looking.current) return;
    looking.current = true;
    for (let looked: Point | undefined; at.current && at.current !== looked; ) {
      looked = at.current;
      const found = await api.invoke('browser.pointAt', { id: sessionId, at: looked }).catch(() => null);
      setPointed(at.current ? found : null);
    }
    looking.current = false;
  };
  const pointTo = (point: Point | undefined) => {
    at.current = point;
    if (point) void look();
    else setPointed(null);
  };
  const pointOf = ({ clientX: x, clientY: y }: Pick<PointerEvent, 'clientX' | 'clientY'>): Point => ({ x, y });
  return (
    <div
      className="browser-pick"
      data-testid="browser-pick"
      onPointerMove={(event) => pointTo(pointOf(event))}
      onPointerLeave={() => pointTo(undefined)}
      onClick={(event) => onPick(api.invoke('browser.pick', { id: sessionId, at: pointOf(event) }))}
      onWheel={(event) => {
        const point = pointOf(event);
        void onScroll(point, { x: event.deltaX, y: event.deltaY }).then(() => at.current && pointTo({ ...at.current }));
      }}
    >
      {pointed && (
        <div className="browser-outline" style={{ left: pointed.box.x, top: pointed.box.y, width: pointed.box.width, height: pointed.box.height }}>
          <span className={`tech ellipsis${pointed.box.y < ROOM_FOR_TAG ? ' under' : ''}`}>{pointed.tag}</span>
        </div>
      )}
    </div>
  );
}

export function PickingBar({ onCancel }: { onCancel: () => void }) {
  const cancel = useRef(onCancel);
  cancel.current = onCancel;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      cancel.current();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  return (
    <div className="browser-picking">
      <SquareDashedMousePointer className="sm" />
      <span className="ellipsis" role="status">
        Click what the agent should look at
      </span>
      <button type="button" onClick={onCancel}>
        Cancel <kbd>Esc</kbd>
      </button>
    </div>
  );
}
