import { isActionKind } from './browser-words';
import type { PageAction, Target } from './page-action';
import type { PageSize } from '../../shared/browser';

type Args = Record<string, unknown>;

export class WrongArguments extends Error {}

export function actionOf(args: Args, nodeOf: (ref: string) => number): PageAction {
  const { action: kind } = args;
  if (!isActionKind(kind)) throw new WrongArguments('The action is click, type, press, hover, select, scroll or drag.');
  const node = (ref: unknown) => (typeof ref === 'string' && ref.trim() ? nodeOf(ref.trim().replace(/^\[?ref=|\]$/g, '')) : undefined);
  const target = (ref: unknown, x: unknown, y: unknown): Target | undefined => {
    const found = node(ref);
    if (found !== undefined) return { node: found };
    return isNumber(x) && isNumber(y) ? { x, y } : undefined;
  };
  const at = target(args.ref, args.x, args.y);
  const needed = (found: Target | undefined, what: string) => {
    if (!found) throw new WrongArguments(`Give ${what}: an element's ref from browser_snapshot, or coordinates.`);
    return found;
  };
  const text = (value: unknown, what: string) => {
    if (typeof value !== 'string') throw new WrongArguments(`Give ${what}.`);
    return value;
  };
  switch (kind) {
    case 'click':
      return { kind, at: needed(at, 'what to click'), ...(args.double === true && { double: true }) };
    case 'hover':
      return { kind, at: needed(at, 'what to hover over') };
    case 'type':
      return { kind, text: text(args.text, 'the text to type'), ...(at && { at }), ...(args.replace === true && { replace: true }) };
    case 'press': {
      const focused = node(args.ref);
      return { kind, key: text(args.key, 'the key to press, such as Enter'), ...(focused !== undefined && { node: focused }) };
    }
    case 'select': {
      const list = node(args.ref);
      if (list === undefined) throw new WrongArguments("Give the list to choose from, by its ref from browser_snapshot.");
      return { kind, node: list, option: text(args.option, 'the option to choose') };
    }
    case 'scroll': {
      const by = { x: isNumber(args.deltaX) ? args.deltaX : 0, y: isNumber(args.deltaY) ? args.deltaY : 0 };
      if (!by.x && !by.y) throw new WrongArguments('Give how far to scroll, in pixels, with deltaY (down) or deltaX (right).');
      return { kind, by, ...(at && { at }) };
    }
    case 'drag':
      return { kind, from: needed(at, 'what to drag'), to: needed(target(args.toRef, args.toX, args.toY), 'where to drag it, with toRef or toX and toY') };
  }
}

const SMALLEST = 100;
const LARGEST = 4000;

export function sizeOf({ width, height, fill }: Args): PageSize | undefined {
  if (fill === true) return undefined;
  if (!isNumber(width) || !isNumber(height)) throw new WrongArguments('Give a width and a height, or fill to fill the Browser Panel.');
  if ([width, height].some((side) => side < SMALLEST || side > LARGEST)) throw new WrongArguments(`Give a width and a height from ${SMALLEST} to ${LARGEST} pixels.`);
  return { width: Math.round(width), height: Math.round(height) };
}

function isNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}
