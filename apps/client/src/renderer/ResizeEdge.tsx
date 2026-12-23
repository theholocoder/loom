import { useRef, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent } from 'react';

export type EdgeSide = 'left' | 'right' | 'top';

const EDGES: Record<EdgeSide, { across: boolean; grows: 1 | -1; grow: string; shrink: string }> = {
  left: { across: true, grows: -1, grow: 'ArrowLeft', shrink: 'ArrowRight' },
  right: { across: true, grows: 1, grow: 'ArrowRight', shrink: 'ArrowLeft' },
  top: { across: false, grows: -1, grow: 'ArrowUp', shrink: 'ArrowDown' },
};

const KEY_STEP = 24;

export function ResizeEdge({
  side,
  label,
  controls,
  size,
  min,
  max,
  preferred,
  onResize,
  onReset,
}: {
  side: EdgeSide;
  label: string;
  controls: string;
  size: number;
  min: number;
  max: number;
  preferred: number;
  onResize: (size: number, done: boolean) => void;
  onReset?: () => void;
}) {
  const resize = useRef(onResize);
  resize.current = onResize;
  const { across, grows, grow, shrink } = EDGES[side];
  const bodyClass = across ? 'resizing' : 'resizing-rows';
  const clamp = (to: number) => Math.min(Math.max(to, min), max);
  const start = (event: ReactMouseEvent) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const from = { at: across ? event.clientX : event.clientY, size };
    const sizeAt = (e: MouseEvent) => clamp(from.size + grows * ((across ? e.clientX : e.clientY) - from.at));
    let moved = false;
    const move = (e: MouseEvent) => {
      moved ||= sizeAt(e) !== from.size;
      if (moved) resize.current(sizeAt(e), false);
    };
    const up = (e: MouseEvent) => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      document.body.classList.remove(bodyClass);
      if (moved || sizeAt(e) !== from.size) resize.current(sizeAt(e), true);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
    document.body.classList.add(bodyClass);
  };
  const key = (event: ReactKeyboardEvent) => {
    const by = event.key === grow ? KEY_STEP : event.key === shrink ? -KEY_STEP : 0;
    if (!by) return;
    event.preventDefault();
    onResize(clamp(size + by), true);
  };
  return (
    <div
      className={`resize-edge ${side}`}
      role="separator"
      aria-orientation={across ? 'vertical' : 'horizontal'}
      aria-label={label}
      aria-controls={controls}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={size}
      title="Drag to resize, double-click to reset"
      tabIndex={0}
      onMouseDown={start}
      onDoubleClick={() => (onReset ? onReset() : onResize(clamp(preferred), true))}
      onKeyDown={key}
    />
  );
}
