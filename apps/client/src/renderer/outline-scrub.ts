export const TURN_PX = 22;
const EDGE_PX = 34;
const SLOWEST_TURNS_PER_S = 5;
const FASTEST_TURNS_PER_S = 70;

export interface Scrub {
  grabbed: number;
  last: number;
  height: number;
  fromY: number;
  y: number;
  carried: number;
  heldMs: number;
}

export function grab(grabbed: number, last: number, y: number, height: number): Scrub {
  return { grabbed, last, height, fromY: y, y, carried: 0, heldMs: 0 };
}

export function positionOf({ grabbed, last, fromY, y, carried }: Scrub): number {
  return Math.min(Math.max(grabbed + (y - fromY) / TURN_PX + carried, 0), last);
}

export function targetOf(scrub: Scrub): number {
  return Math.round(positionOf(scrub));
}

export function dragTo(scrub: Scrub, y: number): Scrub {
  return { ...scrub, y };
}

export function holdFor(scrub: Scrub, ms: number): Scrub {
  const past = pastEdge(scrub);
  if (past === 0) return scrub.heldMs === 0 ? scrub : { ...scrub, heldMs: 0 };
  const heldMs = scrub.heldMs + ms;
  const speed = Math.min(FASTEST_TURNS_PER_S, SLOWEST_TURNS_PER_S + Math.abs(past) / 6 + heldMs / 45);
  const moved = { ...scrub, heldMs, carried: scrub.carried + (Math.sign(past) * speed * ms) / 1000 };
  const position = positionOf(moved);
  if (position > 0 && position < moved.last) return moved;
  return { ...moved, carried: position - moved.grabbed - (moved.y - moved.fromY) / TURN_PX };
}

function pastEdge({ y, fromY, height }: Scrub): number {
  if (y < fromY) return Math.min(0, y - EDGE_PX);
  return Math.max(0, y - (height - EDGE_PX));
}
