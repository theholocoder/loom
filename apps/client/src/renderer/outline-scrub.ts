const TURN_PX = 22;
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

export function positionOf({ grabbed, fromY, y, carried }: Scrub): number {
  return grabbed + (y - fromY) / TURN_PX + carried;
}

export function targetOf(scrub: Scrub): number {
  return Math.round(positionOf(scrub));
}

export function dragTo(scrub: Scrub, y: number): Scrub {
  return keptInside({ ...scrub, y });
}

export function holdFor(scrub: Scrub, ms: number): Scrub {
  const past = pastEdge(scrub);
  if (past === 0) return scrub.heldMs === 0 ? scrub : { ...scrub, heldMs: 0 };
  const heldMs = scrub.heldMs + ms;
  const speed = Math.min(FASTEST_TURNS_PER_S, SLOWEST_TURNS_PER_S + Math.abs(past) / 6 + heldMs / 45);
  return keptInside({ ...scrub, heldMs, carried: scrub.carried + (Math.sign(past) * speed * ms) / 1000 });
}

function keptInside(scrub: Scrub): Scrub {
  const position = positionOf(scrub);
  const kept = Math.min(Math.max(position, 0), scrub.last);
  return kept === position ? scrub : { ...scrub, carried: scrub.carried + kept - position };
}

function pastEdge({ y, fromY, height }: Scrub): number {
  if (y < fromY) return Math.min(0, y - EDGE_PX);
  return Math.max(0, y - (height - EDGE_PX));
}
