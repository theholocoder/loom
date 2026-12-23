import type { Rect } from '../../shared/browser';

export function boundsOf(quad: number[]): Rect {
  const [xs, ys] = [quad.filter((_, i) => i % 2 === 0), quad.filter((_, i) => i % 2 === 1)];
  const [x, y] = [Math.min(...xs), Math.min(...ys)];
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

export const hasNoLayout = (error: Error) => /could not compute content quads|does not have a layout object/i.test(error.message);
