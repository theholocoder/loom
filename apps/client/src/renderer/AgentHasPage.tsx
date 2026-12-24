import { Bot, Hand } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Point } from '../shared/browser';
import { PickTool } from './PickOnPage';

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

export function AgentHasPage({ acting, onPick, onTakeControl, onScroll }: { acting: string | undefined; onPick?: () => void; onTakeControl: () => void; onScroll: (at: Point, by: Point) => void }) {
  const [nudges, setNudges] = useState(0);
  useEffect(() => {
    if (!nudges) return;
    const end = setTimeout(() => setNudges(0), NUDGE_LASTS_MS);
    return () => clearTimeout(end);
  }, [nudges]);
  return (
    <div className="browser-held">
      <div
        className={acting ? 'browser-veil acting' : 'browser-veil'}
        data-testid="browser-veil"
        onPointerDown={() => setNudges((times) => times + 1)}
        onWheel={({ clientX, clientY, deltaX, deltaY }) => onScroll({ x: clientX, y: clientY }, { x: deltaX, y: deltaY })}
      />
      {onPick && <PickTool onPick={onPick} />}
      {nudges > 0 ? (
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
    </div>
  );
}
