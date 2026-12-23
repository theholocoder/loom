import { ArrowUpToLine, GripVertical } from 'lucide-react';
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode, type RefObject } from 'react';
import { formatDuration } from './Dashboard';
import { isFreeEscape } from './escape';
import { MessageTime, withDays } from './MessageTimes';
import { isFocusLost } from './modal-focus';
import { outlined, sameTurn, type OutlinedTurn, type PromptedTurn } from './outline';
import { dragTo, grab, holdFor, positionOf, targetOf, type Scrub } from './outline-scrub';

const HANDLE_PX = 28;
const BELOW_START_PX = 40;
const MOVED_PX = 4;
const LEAVING_MS = 220;
const READING_LINE_PX = 12;

interface PointedTurn {
  turn: number;
  top: number;
  bottom: number;
}

interface PlacedTurn {
  turn: number;
  top: number;
}

export function ConversationOutline({
  conversation,
  turns,
  zoomedOut,
  onZoom,
  onShowTurn,
  onShowStart,
  children,
}: {
  conversation: RefObject<HTMLElement | null>;
  turns: PromptedTurn[];
  zoomedOut: boolean;
  onZoom: (out: boolean) => void;
  onShowTurn: (itemId: number) => void;
  onShowStart: () => void;
  children: ReactNode;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLElement>(null);
  const mouseY = useRef<number>(undefined);
  const openAround = useRef<{ turn: number; y: number }>(undefined);
  const dragged = useRef(false);
  const mouseOutside = useRef(false);
  const drag = useRef<{ scrub?: Scrub; stop: () => void }>(undefined);
  const [pointed, setPointed] = useState<PointedTurn>();
  const [onHandle, setOnHandle] = useState(false);
  const [scrub, setScrub] = useState<Scrub>();
  const [here, setHere] = useState(0);
  const [leftItem, setLeftItem] = useState<number>();
  const [landed, setLanded] = useState<{ itemId: number }>();
  const [lingering, setLingering] = useState(false);
  const zoomed = zoomedOut && turns.length > 0;
  const outline = useOutlined(turns, zoomed || lingering);

  const placedTurns = (): PlacedTurn[] => {
    const tops = new Map<string, number>();
    for (const element of conversation.current?.querySelectorAll<HTMLElement>('[data-item-id]') ?? []) {
      const id = element.dataset.itemId!;
      if (!tops.has(id)) tops.set(id, element.offsetTop);
    }
    const placed = turns.flatMap(({ prompt }, turn) => {
      const top = tops.get(String(prompt.id));
      return top === undefined ? [] : [{ turn, top }];
    });
    const [firstShown] = tops.keys();
    const first = placed[0]?.turn ?? turns.length;
    const startsInTurnBefore = firstShown !== undefined && first > 0 && firstShown !== String(turns[first]?.prompt.id);
    return startsInTurnBefore ? [{ turn: first - 1, top: 0 }, ...placed] : placed;
  };
  const pointTo = (y: number) => {
    const chat = conversation.current;
    const placed = placedTurns();
    if (!chat || !placed.length) return setPointed(undefined);
    const at = zoomed ? placed.findIndex(({ turn }) => turn === here) : Math.max(0, placed.findLastIndex(({ top }) => top <= chat.scrollTop + y));
    if (at === -1) return;
    const end = placed[at + 1]?.top ?? chat.scrollHeight;
    setPointed({ turn: placed[at]!.turn, top: Math.max(0, placed[at]!.top - chat.scrollTop), bottom: Math.min(chat.clientHeight, end - chat.scrollTop) });
  };
  const turnBeingRead = (): number => {
    const chat = conversation.current;
    const placed = placedTurns();
    if (!chat || !placed.length) return turns.length - 1;
    if (chat.scrollHeight - chat.scrollTop - chat.clientHeight < 1) return placed.at(-1)!.turn;
    return (placed.findLast(({ top }) => top <= chat.scrollTop + READING_LINE_PX) ?? placed[0]!).turn;
  };
  const yIn = (event: { clientY: number }) => event.clientY - (frame.current?.getBoundingClientRect().top ?? 0);
  const heightOfView = () => conversation.current?.clientHeight ?? 0;

  const goTo = (turn: number) => {
    const { id } = turns[turn]!.prompt;
    if (turn !== here) setLeftItem(turns[here]?.prompt.id);
    onZoom(false);
    if (turn === 0) onShowStart();
    else onShowTurn(id);
    setLanded({ itemId: id });
  };
  const zoomOutAround = (turn: number, y: number) => {
    if (!zoomed) openAround.current = { turn, y };
    onZoom(true);
  };

  const changeScrub = (next: Scrub | undefined) => {
    if (drag.current) drag.current.scrub = next;
    setScrub(next);
  };
  const endDrag = () => {
    drag.current?.stop();
    drag.current = undefined;
    setScrub(undefined);
    if (mouseOutside.current) leave();
  };
  const latest = useRef({ goTo, zoomOutAround, pointTo, endDrag, onZoom });
  latest.current = { goTo, zoomOutAround, pointTo, endDrag, onZoom };
  useEffect(() => () => drag.current?.stop(), []);

  const startDrag = (event: ReactMouseEvent) => {
    if (event.button !== 0 || !pointed) return;
    event.preventDefault();
    dragged.current = false;
    const grabbed = grab(pointed.turn, turns.length - 1, yIn(event), heightOfView());
    const move = (e: MouseEvent) => {
      const y = yIn(e);
      const scrubbing = drag.current?.scrub;
      if (scrubbing) return changeScrub(dragTo(scrubbing, y));
      if (Math.abs(y - grabbed.fromY) < MOVED_PX) return;
      dragged.current = true;
      latest.current.zoomOutAround(grabbed.grabbed, y);
      changeScrub(dragTo(grabbed, y));
    };
    const up = (e: MouseEvent) => {
      const dropped = drag.current?.scrub;
      if (dropped) mouseY.current = yIn(e);
      latest.current.endDrag();
      if (!dropped) return;
      if (targetOf(dropped) === dropped.grabbed) latest.current.onZoom(false);
      else latest.current.goTo(targetOf(dropped));
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
    drag.current = {
      stop: () => {
        window.removeEventListener('mousemove', move);
        window.removeEventListener('mouseup', up);
      },
    };
  };
  const clickHandle = (event: ReactMouseEvent) => {
    if (dragged.current) return void (dragged.current = false);
    if (event.detail > 1) goTo(0);
    else if (zoomed) onZoom(false);
    else if (pointed) zoomOutAround(pointed.turn, yIn(event));
  };

  const scrubbing = scrub !== undefined;
  useEffect(() => {
    if (!scrubbing) return;
    let last = performance.now();
    let frameId = requestAnimationFrame(function run(now) {
      const held = drag.current?.scrub;
      if (held) {
        const next = holdFor(held, Math.min(50, Math.max(0, now - last)));
        if (next !== held) changeScrub(next);
      }
      last = now;
      frameId = requestAnimationFrame(run);
    });
    return () => cancelAnimationFrame(frameId);
  }, [scrubbing]);

  const rows = () => [...(list.current?.querySelectorAll<HTMLElement>('.outline-turn') ?? [])];
  const alignTo = (position: number, y: number) => {
    const all = rows();
    const middleOf = (row: HTMLElement) => row.offsetTop + row.offsetHeight / 2;
    const above = all[Math.floor(position)];
    if (!above || !list.current) return;
    const below = all[Math.ceil(position)] ?? above;
    list.current.scrollTop = middleOf(above) + (middleOf(below) - middleOf(above)) * (position % 1) - y;
  };
  const handleY = (y: number) => Math.min(Math.max(y, BELOW_START_PX + HANDLE_PX / 2), Math.max(heightOfView() - HANDLE_PX / 2, 0));

  const wasZoomed = useRef(false);
  useLayoutEffect(() => {
    if (zoomed === wasZoomed.current) return;
    wasZoomed.current = zoomed;
    if (!zoomed) {
      endDrag();
      if (isFocusLost() || list.current?.contains(document.activeElement)) conversation.current?.focus({ preventScroll: true });
      const gone = setTimeout(() => setLingering(false), LEAVING_MS);
      return () => clearTimeout(gone);
    }
    setLingering(true);
    const reading = turnBeingRead();
    const { turn, y } = openAround.current ?? { turn: reading, y: heightOfView() / 2 };
    openAround.current = undefined;
    setHere(reading);
    frame.current?.style.setProperty('--zoom-y', `${y}px`);
    alignTo(turn, handleY(y));
    rows()[turn]?.focus({ preventScroll: true });
  }, [zoomed]);
  useLayoutEffect(() => {
    if (scrub) alignTo(positionOf(scrub), handleY(scrub.y));
  }, [scrub]);

  useEffect(() => {
    if (!zoomed) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isFreeEscape(event)) return;
      event.preventDefault();
      latest.current.onZoom(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [zoomed]);

  useEffect(() => {
    if (!landed) return;
    const prompt = conversation.current?.querySelector(`[data-item-id="${landed.itemId}"] .bubble`);
    prompt?.animate?.([{ outline: '2px solid var(--accent)' }, { outline: '2px solid var(--accent)', offset: 0.5 }, { outline: '2px solid transparent' }], 1200);
  }, [landed]);

  const pointMoved = (event: ReactMouseEvent) => {
    mouseOutside.current = false;
    if ((zoomed && pointed) || drag.current || (event.target instanceof Element && event.target.closest('.turn-handle'))) return;
    mouseY.current = yIn(event);
    pointTo(mouseY.current);
  };
  const scrolled = () => {
    if (!zoomed && mouseY.current !== undefined) pointTo(mouseY.current);
  };
  const leave = () => {
    mouseOutside.current = true;
    if (drag.current) return;
    mouseY.current = undefined;
    setPointed(undefined);
    setOnHandle(false);
  };

  const target = scrub && targetOf(scrub);
  const middle = scrub ? handleY(scrub.y) : pointed && (zoomed ? handleY((pointed.top + pointed.bottom) / 2) : (pointed.top + pointed.bottom) / 2);
  const className = ['conversation', zoomed && 'zoomed', scrubbing && 'scrubbing'].filter(Boolean).join(' ');
  return (
    <div ref={frame} className={className} onMouseMove={pointMoved} onMouseLeave={leave} onScrollCapture={scrolled}>
      <div className="conversation-view" inert={zoomed}>
        {children}
      </div>
      {onHandle && pointed && !zoomed && <div className="turn-tint" style={{ top: pointed.top, height: pointed.bottom - pointed.top }} />}
      {(zoomed || lingering) && (
        <OutlineList list={list} turns={outline} here={here} leftItem={leftItem} target={target} leaving={!zoomed} onPick={goTo} />
      )}
      {zoomed && (
        <button type="button" className="outline-start" aria-label="Start of the conversation" title="Start of the conversation" onClick={() => goTo(0)}>
          <ArrowUpToLine className="sm" />
        </button>
      )}
      {middle !== undefined && turns.length > 0 && (
        <button
          type="button"
          tabIndex={-1}
          className="turn-handle"
          style={{ transform: `translateY(${middle - HANDLE_PX / 2}px)` } satisfies CSSProperties}
          aria-label={zoomed ? 'Back to the conversation' : 'Zoom out of the conversation'}
          title={zoomed ? undefined : 'Drag to move between turns, click to zoom out, double-click for the start'}
          onMouseDown={startDrag}
          onClick={clickHandle}
          onMouseEnter={() => setOnHandle(true)}
          onMouseLeave={() => setOnHandle(false)}
        >
          <GripVertical className="sm" />
        </button>
      )}
    </div>
  );
}

function useOutlined(turns: PromptedTurn[], shown: boolean): OutlinedTurn[] {
  const known = useRef(new Map<number, { from: PromptedTurn; outlined: OutlinedTurn }>());
  return useMemo(() => {
    if (!shown) return [];
    const entries = turns.map((from) => {
      const entry = known.current.get(from.prompt.id);
      return entry && sameTurn(entry.from, from) ? entry : { from, outlined: outlined(from) };
    });
    known.current = new Map(entries.map((entry) => [entry.from.prompt.id, entry]));
    return entries.map((entry) => entry.outlined);
  }, [turns, shown]);
}

function OutlineList({
  list,
  turns,
  here,
  leftItem,
  target,
  leaving,
  onPick,
}: {
  list: RefObject<HTMLElement | null>;
  turns: OutlinedTurn[];
  here: number;
  leftItem: number | undefined;
  target: number | undefined;
  leaving: boolean;
  onPick: (turn: number) => void;
}) {
  const pick = useRef(onPick);
  pick.current = onPick;
  const pickTurn = useMemo(() => (turn: number) => pick.current(turn), []);
  const moveFocus = (event: ReactKeyboardEvent<HTMLElement>) => {
    const rows = [...event.currentTarget.querySelectorAll<HTMLElement>('.outline-turn')];
    const at = rows.indexOf(document.activeElement as HTMLElement);
    const to = { ArrowUp: at - 1, ArrowDown: at + 1, Home: 0, End: rows.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    rows[to]?.focus();
  };
  return (
    <nav ref={list} className={leaving ? 'outline leaving' : 'outline'} aria-label="Outline" aria-hidden={leaving || undefined} inert={leaving} onKeyDown={moveFocus}>
      {withDays(
        turns,
        (turn) => turn.at,
        (turn, at) => (
          <OutlineTurn key={turn.itemId} turn={turn} index={at} mark={at === here ? 'You are here' : turn.itemId === leftItem ? 'You left here' : undefined} here={at === here} target={at === target} onPick={pickTurn} />
        ),
      )}
    </nav>
  );
}

const OutlineTurn = memo(function OutlineTurn({ turn, index, mark, here, target, onPick }: { turn: OutlinedTurn; index: number; mark: string | undefined; here: boolean; target: boolean; onPick: (turn: number) => void }) {
  return (
    <button type="button" className="outline-turn" aria-current={here || undefined} data-target={target || undefined} onClick={() => onPick(index)}>
      <span className="asked">{turn.asked}</span>
      <span className="when">
        {mark && <span className="mark">{mark}</span>}
        <MessageTime at={turn.at} />
      </span>
      <span className="answered">{turn.answered}</span>
      <span className="when">{turn.workedMs !== undefined && turn.workedMs >= 1000 && formatDuration(turn.workedMs)}</span>
    </button>
  );
});
