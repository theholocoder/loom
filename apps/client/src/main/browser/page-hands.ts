import type { Point } from '../../shared/browser';
import type { ClosedFrames } from './closed-frames';
import { ElementGone, NoSuchOption, type PageAction, type Target } from './page-action';
import type { PageDebugger } from './page-debugger';
import { keyStroke, usesClipboard } from './page-keys';

const READINGS = 60;
const READING_MS = 25;
const STILL_READINGS = 3;
const LETTER_MS = 30;
const TYPING_MS = 1_500;
const DRAG_STEPS = 12;
const NOWHERE = { x: -1, y: -1 };
const LEFT = { button: 'left', buttons: 1 };

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Chosen = { chosen: true } | { chosen: false; options?: string[] };

function choose(this: Element, wanted: string): Chosen {
  if (!(this instanceof HTMLSelectElement)) return { chosen: false };
  const options = [...this.options];
  const option = options.find(({ value, disabled }) => value === wanted && !disabled) ?? options.find(({ label, disabled }) => label.trim() === wanted.trim() && !disabled);
  if (!option) return { chosen: false, options: options.slice(0, 50).map(({ label }) => label.trim().slice(0, 80)) };
  this.value = option.value;
  option.selected = true;
  for (const type of ['input', 'change']) this.dispatchEvent(new Event(type, { bubbles: true }));
  return { chosen: true };
}

function setPicked(this: Element, value: string): boolean {
  if (!(this instanceof HTMLInputElement) || !['date', 'time', 'datetime-local', 'month', 'week', 'color', 'range'].includes(this.type)) return false;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(this, value);
  for (const type of ['input', 'change']) this.dispatchEvent(new Event(type, { bubbles: true }));
  return true;
}

export class PageHands {
  private pressing = false;
  private scrolling: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly page: PageDebugger,
    private readonly closed: ClosedFrames,
  ) {}

  async act(action: PageAction, signal: AbortSignal): Promise<void> {
    this.pressing = true;
    try {
      await this.scrolling;
      signal.throwIfAborted();
      await this.perform(action, signal);
    } finally {
      this.pressing = false;
    }
  }

  async scrolledByUser({ x, y }: Point, by: Point): Promise<void> {
    if (this.pressing) return;
    this.scrolling = this.wheel({ x, y }, by).catch(() => undefined);
    await this.scrolling;
  }

  private async perform(action: PageAction, signal: AbortSignal): Promise<void> {
    switch (action.kind) {
      case 'click':
        return this.click(await this.openPointOf(action.at, signal), action.double ? 2 : 1, signal);
      case 'hover':
        return this.mouse('mouseMoved', await this.openPointOf(action.at, signal));
      case 'type':
        return this.type(action, signal);
      case 'press':
        if (action.node !== undefined) await this.onNode('DOM.focus', action.node);
        return this.press(action.key);
      case 'select': {
        const result = await this.call<Chosen>(action.node, choose, action.option);
        if (!result.chosen) throw result.options ? new NoSuchOption(result.options) : new Error('only a list made with <select> can be chosen from this way. Click it, then click the option');
        return;
      }
      case 'scroll':
        return this.wheel(await this.openPointOf(action.at ?? (await this.middle()), signal), action.by);
      case 'drag':
      {
        const from = await this.openPointOf(action.from, signal);
        const to = 'node' in action.to ? await this.centreOf(action.to.node) : action.to;
        return this.closed.outOfReach([from, to], () => this.drag(from, action.to, signal));
      }
    }
  }

  private async type({ at, text, replace }: Extract<PageAction, { kind: 'type' }>, signal: AbortSignal): Promise<void> {
    if (at) {
      if ('node' in at && (await this.call<boolean>(at.node, setPicked, text))) return;
      await this.click(await this.openPointOf(at, signal), 1, signal);
    }
    this.closed.checkKeyboard();
    if (replace) {
      await this.page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2, commands: ['selectAll'] });
      await this.page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 });
      if (text === '') return this.press('Delete');
    }
    const letters = [...text];
    const atOnce = Math.max(1, Math.ceil(letters.length / (TYPING_MS / LETTER_MS)));
    for (let from = 0; from < letters.length; from += atOnce) {
      signal.throwIfAborted();
      this.closed.checkKeyboard();
      await this.page.send('Input.insertText', { text: letters.slice(from, from + atOnce).join('') });
      await pause(LETTER_MS);
    }
  }

  private async press(key: string): Promise<void> {
    const stroke = keyStroke(key);
    if (!stroke) throw new Error(`“${key}” isn't a key. Use names such as Enter, Escape, ArrowDown, a or Control+a`);
    if (usesClipboard(stroke)) throw new Error("this key uses the clipboard, which is the user's. Type the text instead");
    this.closed.checkKeyboard();
    await this.page.send('Input.dispatchKeyEvent', { type: stroke.text === undefined ? 'rawKeyDown' : 'keyDown', ...stroke });
    const { text: _, ...up } = stroke;
    await this.page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...up });
  }

  private async click(at: Point, clicks: 1 | 2, signal: AbortSignal): Promise<void> {
    const { document } = this.closed;
    await this.closed.outOfReach([at], async () => {
      await this.mouse('mouseMoved', at);
      for (let clickCount = 1; clickCount <= clicks; clickCount++) {
        await this.closed.checkPoint(at);
        this.closed.checkSame(document);
        signal.throwIfAborted();
        await this.mouse('mousePressed', at, { ...LEFT, clickCount });
        await this.mouse('mouseReleased', at, { ...LEFT, buttons: 0, clickCount });
      }
    });
  }

  private async drag(from: Point, target: Target, signal: AbortSignal): Promise<void> {
    await this.mouse('mouseMoved', from);
    await this.closed.checkPoint(from);
    signal.throwIfAborted();
    await this.mouse('mousePressed', from, { ...LEFT, clickCount: 1 });
    let at = from;
    try {
      const to = 'node' in target ? await this.centreOf(target.node) : target;
      await this.closed.checkPoint(to);
      for (let step = 1; step <= DRAG_STEPS; step++) {
        signal.throwIfAborted();
        at = { x: from.x + ((to.x - from.x) * step) / DRAG_STEPS, y: from.y + ((to.y - from.y) * step) / DRAG_STEPS };
        await this.mouse('mouseMoved', at, LEFT);
        await pause(LETTER_MS / 2);
      }
      await this.closed.checkPoint(at);
    } catch (error) {
      at = NOWHERE;
      throw error;
    } finally {
      await this.mouse('mouseReleased', at, { ...LEFT, buttons: 0, clickCount: 1 });
    }
  }

  private async mouse(type: string, { x, y }: Point, more: object = {}): Promise<void> {
    await this.page.send('Input.dispatchMouseEvent', { type, x, y, ...more });
  }

  private async wheel({ x, y }: Point, by: Point): Promise<void> {
    await this.page.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: by.x, deltaY: by.y });
  }

  private async openPointOf(target: Target, signal: AbortSignal): Promise<Point> {
    const at = await this.pointOf(target, signal);
    await this.closed.checkPoint(at);
    return at;
  }

  private async pointOf(target: Target, signal: AbortSignal): Promise<Point> {
    if (!('node' in target)) return target;
    let last: Point | undefined;
    let still = 0;
    for (let reading = 0; reading < READINGS; reading++) {
      signal.throwIfAborted();
      await this.onNode('DOM.scrollIntoViewIfNeeded', target.node);
      const at = await this.centreOf(target.node);
      still = last && last.x === at.x && last.y === at.y ? still + 1 : 0;
      if (still === STILL_READINGS) return at;
      last = at;
      await pause(READING_MS);
    }
    throw new Error('the element keeps moving');
  }

  private async centreOf(node: number): Promise<Point> {
    const { quads } = await this.onNode<{ quads: number[][] }>('DOM.getContentQuads', node);
    const quad = quads[0];
    if (!quad) throw new Error("the element isn't visible");
    const { width, height } = await this.viewport();
    const [xs, ys] = [quad.filter((_, i) => i % 2 === 0), quad.filter((_, i) => i % 2 === 1)];
    const middle = (values: number[], end: number) => (Math.max(0, Math.min(...values)) + Math.min(end, Math.max(...values))) / 2;
    return { x: middle(xs, width), y: middle(ys, height) };
  }

  private async middle(): Promise<Point> {
    const { width, height } = await this.viewport();
    return { x: width / 2, y: height / 2 };
  }

  private async viewport(): Promise<{ width: number; height: number }> {
    const { cssLayoutViewport } = await this.page.send<{ cssLayoutViewport: { clientWidth: number; clientHeight: number } }>('Page.getLayoutMetrics');
    return { width: cssLayoutViewport.clientWidth, height: cssLayoutViewport.clientHeight };
  }

  private async call<T>(node: number, run: (this: Element, given: string) => T, given: string): Promise<T> {
    const { object } = await this.onNode<{ object: { objectId: string } }>('DOM.resolveNode', node);
    const { result } = await this.page.send<{ result: { value: T } }>('Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: run.toString(), arguments: [{ value: given }], returnByValue: true });
    return result.value;
  }

  private async onNode<T = object>(method: string, backendNodeId: number): Promise<T> {
    try {
      return await this.page.send<T>(method, { backendNodeId });
    } catch (error) {
      const why = (error as Error).message;
      if (/no node with given id|node is detached|could not find node|does not belong to the document/i.test(why)) throw new ElementGone(why);
      if (/does not have a layout object|could not compute content quads/i.test(why)) throw new Error("the element isn't visible", { cause: error });
      if (/not focusable/i.test(why)) throw new Error("the element can't take the keyboard", { cause: error });
      throw error;
    }
  }
}
