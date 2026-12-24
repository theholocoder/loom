import type { ActionKind } from './page-action';

export interface Words {
  did: string;
  doing: string;
}

type Args = Record<string, unknown>;

const ACTIONS: Record<ActionKind, Words> = {
  click: { did: 'Click', doing: 'Clicking' },
  hover: { did: 'Hover over', doing: 'Hovering over' },
  type: { did: 'Type in', doing: 'Typing in' },
  press: { did: 'Press', doing: 'Pressing' },
  select: { did: 'Choose', doing: 'Choosing' },
  scroll: { did: 'Scroll', doing: 'Scrolling' },
  drag: { did: 'Drag', doing: 'Dragging' },
};

const MAX_SHOWN = 60;

export const isActionKind = (value: unknown): value is ActionKind => typeof value === 'string' && Object.hasOwn(ACTIONS, value);

export function wordsOf(tool: string, args: Args, whatOf: (ref: string) => string | undefined): Words {
  const both = (did: string, doing: string, rest: string): Words => ({ did: `${did}${rest}`, doing: `${doing}${rest}` });
  const at = (ref: unknown, x: unknown, y: unknown) => (typeof ref === 'string' ? (whatOf(ref) ?? 'an element') : typeof x === 'number' && typeof y === 'number' ? `the point ${x}, ${y}` : undefined);
  switch (tool) {
    case 'browser_status':
      return both('Check', 'Checking', ' the page');
    case 'browser_open':
      return both('Open', 'Opening', ` ${textOf(args.address) ?? 'a page'}`);
    case 'browser_snapshot':
      return args.image === true ? { did: 'Read the page and take a screenshot', doing: 'Taking a screenshot' } : both('Read', 'Reading', ' the page');
    case 'browser_wait_for':
      return both('Wait', 'Waiting', ` for ${textOf(args.address) ?? quoted(textOf(args.text) ?? textOf(args.element) ?? 'the page')}${args.gone === true ? ' to go' : ''}`);
    case 'browser_evaluate':
      return both('Run', 'Running', ' JavaScript in the page');
    case 'browser_resize':
      return args.fill === true ? both('Fill', 'Filling', ' the Panel with the page') : both('Resize', 'Resizing', ` the page to ${textOf(args.width) ?? '?'} × ${textOf(args.height) ?? '?'}`);
    case 'browser_dialog':
      return args.accept === true ? both('Accept', 'Accepting', ' the page’s alert') : both('Dismiss', 'Dismissing', ' the page’s alert');
    case 'browser_act': {
      if (!isActionKind(args.action)) return both('Use', 'Using', ' the page');
      const { did, doing } = ACTIONS[args.action];
      const target = at(args.ref, args.x, args.y);
      if (args.action === 'press') return both(did, doing, ` ${textOf(args.key) ?? 'a key'}`);
      if (args.action === 'select') return both(did, doing, ` ${quoted(textOf(args.option) ?? '')}${target ? ` in ${target}` : ''}`);
      if (args.action === 'drag') return both(did, doing, ` ${target ?? 'an element'} to ${at(args.toRef, args.toX, args.toY) ?? 'a place'}`);
      if (args.action === 'scroll') return both(did, doing, target ? ` ${target}` : ' the page');
      return both(did, doing, ` ${target ?? 'the page'}`);
    }
    default:
      return both('Use', 'Using', ' the page');
  }
}

function textOf(value: unknown): string | undefined {
  if (typeof value === 'number') return String(value);
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

export function quoted(text: string): string {
  return `“${text.length > MAX_SHOWN ? `${text.slice(0, MAX_SHOWN)}…` : text}”`;
}
