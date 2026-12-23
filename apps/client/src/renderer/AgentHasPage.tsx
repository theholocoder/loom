import { Bot, Hand } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Point } from '../shared/browser';

const CAPTION_LINGERS_MS = 1100;
const NUDGE_LASTS_MS = 2600;

export function useLingering(sentence: string | undefined): string | undefined {
  const [shown, setShown] = useState(sentence);
  useEffect(() => {
    if (sentence) return setShown(sentence);
    const fade = setTimeout(() => setShown(undefined), CAPTION_LINGERS_MS);
    return () => clearTimeout(fade);
  }, [sentence]);
  return sentence ?? shown;
}

export function AgentHasPage({ acting, onTakeControl, onScroll }: { acting: string | undefined; onTakeControl: () => void; onScroll: (at: Point, by: Point) => void }) {
  const [nudges, setNudges] = useState(0);
  const [nudged, setNudged] = useState(false);
  useEffect(() => {
    if (!nudges) return;
    setNudged(true);
    const end = setTimeout(() => setNudged(false), NUDGE_LASTS_MS);
    return () => clearTimeout(end);
  }, [nudges]);
  return (
    <>
      <div
        className={acting ? 'browser-veil acting' : 'browser-veil'}
        data-testid="browser-veil"
        onPointerDown={() => setNudges((times) => times + 1)}
        onWheel={({ clientX, clientY, deltaX, deltaY }) => onScroll({ x: clientX, y: clientY }, { x: deltaX, y: deltaY })}
      />
      {nudged ? (
        <div className="browser-caption nudge" role="status">
          <Bot className="sm" />
          <span className="ellipsis">The agent has control</span>
          <button type="button" onClick={onTakeControl}>
            <Hand className="sm" /> Take control
          </button>
        </div>
      ) : (
        acting && (
          <div className="browser-caption" role="status">
            <span className="browser-pulse" />
            <span className="ellipsis">{acting}</span>
          </div>
        )
      )}
    </>
  );
}
