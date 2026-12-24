import type { WebContents } from 'electron';
import { siteOf, type PickedElement, type Point, type Rect } from '../../shared/browser';
import type { PageDebugger } from './page-debugger';

const MAX_HTML = 5_000;
const MAX_ADDRESS = 2_000;
const WORLD = 'loom-picker';

export interface FoundElement {
  tag: string;
  box: Rect;
}

export type DescribedElement = FoundElement & Pick<PickedElement, 'selector' | 'html' | 'frame'>;

function lookAt(x: number, y: number, maxHtml: number): (FoundElement & { selector?: string; html?: string; frame?: string }) | null {
  const MAX_NAME = 40;
  const MAX_ID = 100;
  const MAX_SELECTOR = 1_000;
  const own = <T extends object, A extends unknown[], R>(method: (this: T, ...args: A) => R) => (on: T, ...args: A): R => method.apply(on, args);
  const boxOf = own(Element.prototype.getBoundingClientRect);
  const attribute = own(Element.prototype.getAttribute);
  const rootOf = own(Node.prototype.getRootNode);
  const parentOf = own(Object.getOwnPropertyDescriptor(Node.prototype, 'parentElement')!.get as (this: Element) => Element | null);
  const childrenOf = own(Object.getOwnPropertyDescriptor(Element.prototype, 'children')!.get as (this: Element) => HTMLCollection);
  const nameOf = own(Object.getOwnPropertyDescriptor(Element.prototype, 'localName')!.get as (this: Element) => string);
  const shadowOf = own(Object.getOwnPropertyDescriptor(Element.prototype, 'shadowRoot')!.get as (this: Element) => ShadowRoot | null);
  const inside = (root: Node) => (selector: string) => (root instanceof ShadowRoot ? DocumentFragment.prototype.querySelectorAll.call(root, selector) : root.nodeType === Node.DOCUMENT_NODE ? Document.prototype.querySelectorAll.call(root, selector) : []);

  let at = { x, y };
  let scale = 1;
  let origin = { x: 0, y: 0 };
  let frame: string | undefined;
  let found = Document.prototype.elementFromPoint.call(document, x, y);
  while (found) {
    const root = shadowOf(found);
    const deeper: Element | null = root ? ShadowRoot.prototype.elementFromPoint.call(root, at.x, at.y) : null;
    if (deeper && deeper !== found && rootOf(deeper) === root) {
      found = deeper;
      continue;
    }
    const page = nameOf(found) === 'iframe' ? (found as HTMLIFrameElement).contentDocument : null;
    if (!page) break;
    const { left, top, width } = boxOf(found);
    const { offsetWidth, clientLeft, clientTop } = found as HTMLIFrameElement;
    const by = offsetWidth ? width / offsetWidth : 1;
    const style = getComputedStyle(found);
    const start = { x: left + (clientLeft + parseFloat(style.paddingLeft)) * by, y: top + (clientTop + parseFloat(style.paddingTop)) * by };
    const next = { x: (at.x - start.x) / by, y: (at.y - start.y) / by };
    const within = Document.prototype.elementFromPoint.call(page, next.x, next.y);
    if (!within) break;
    origin = { x: origin.x + start.x * scale, y: origin.y + start.y * scale };
    scale *= by;
    at = next;
    found = within;
    frame = page.URL;
  }
  if (!found) return null;

  const kind = nameOf(found).slice(0, MAX_NAME);
  const textOf = (element: Element): string => {
    const words = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let text = '';
    let last: Element | null = null;
    while (text.length <= MAX_NAME && words.nextNode()) {
      const { data, parentElement } = words.currentNode as Text;
      if (!parentElement || !['script', 'style', 'noscript', 'textarea'].includes(nameOf(parentElement))) {
        const apart = last && parentElement && [[last, parentElement] as const, [parentElement, last] as const].some(([one, other]) => !Node.prototype.contains.call(one, other) && getComputedStyle(one).display !== 'inline');
        text = `${text}${apart ? ' ' : ''}${data.slice(0, 1_000)}`.replace(/\s+/g, ' ').trimStart();
        last = parentElement;
      }
    }
    return text;
  };
  const isButton = kind === 'input' && ['button', 'submit', 'reset'].includes(attribute(found, 'type')?.toLowerCase() ?? '');
  const name = [...['aria-label', 'alt', 'placeholder', 'title', ...(isButton ? ['value'] : [])].map((said) => attribute(found, said)), kind === 'iframe' ? '' : textOf(found)].map((said) => said?.replace(/\s+/g, ' ').trim()).find(Boolean) ?? '';
  const { left, top, width, height } = boxOf(found);
  const looked = {
    tag: name ? `${kind} "${name.length > MAX_NAME ? `${name.slice(0, MAX_NAME)}…` : name}"` : kind,
    box: { x: origin.x + left * scale, y: origin.y + top * scale, width: width * scale, height: height * scale },
  };
  if (!maxHtml) return looked;

  const selectorOf = (element: Element): string => {
    const root = rootOf(element);
    const find = inside(root);
    let selector = '';
    for (let step: Element | null = element; step; step = parentOf(step)) {
      const id = attribute(step, 'id');
      const parent = parentOf(step);
      const same = [...(parent ? childrenOf(parent) : [])].filter((sibling) => nameOf(sibling) === nameOf(step!));
      const own = id && id.length <= MAX_ID && find(`#${CSS.escape(id)}`).length === 1 ? `#${CSS.escape(id)}` : `${CSS.escape(nameOf(step))}${same.length > 1 ? `:nth-of-type(${same.indexOf(step) + 1})` : ''}`;
      selector = selector ? `${own} > ${selector}` : own;
      if (find(selector).length === 1) break;
    }
    return root instanceof ShadowRoot ? `${selectorOf(root.host)} >>> ${selector}` : selector;
  };
  const inert = document.implementation.createHTMLDocument('');
  const holder = inert.createElement('div');
  holder.append(inert.importNode(found, true));
  for (const noise of holder.querySelectorAll('script, style, noscript, template, link, meta')) noise.remove();
  const comments = inert.createTreeWalker(holder, NodeFilter.SHOW_COMMENT);
  const dropped: Node[] = [];
  while (comments.nextNode()) dropped.push(comments.currentNode);
  for (const comment of dropped) (comment as Comment).remove();
  for (const field of holder.querySelectorAll('input')) if (['hidden', 'password'].includes(field.getAttribute('type')?.toLowerCase() ?? '')) field.removeAttribute('value');
  for (const framed of holder.querySelectorAll('iframe')) framed.removeAttribute('srcdoc');
  const html = holder.innerHTML;
  return { ...looked, selector: selectorOf(found).slice(0, MAX_SELECTOR), html: html.length > maxHtml ? `${html.slice(0, maxHtml)}… (cut)` : html, ...(frame !== undefined && { frame }) };
}

export class PagePicker {
  constructor(
    private readonly contents: WebContents,
    private readonly page: PageDebugger,
    private readonly mayUse: (site: string | undefined) => boolean,
  ) {}

  find(at: Point): Promise<FoundElement | null> {
    return this.look(at, 0);
  }

  async describe(at: Point): Promise<(DescribedElement & Pick<PickedElement, 'page' | 'onlyThis'>) | null> {
    const found = (await this.look(at, MAX_HTML)) as DescribedElement | null;
    if (!found) return null;
    const { url } = this.contents.mainFrame;
    const { frame, ...element } = found;
    if (!this.mayUse(siteOf(url))) return { ...element, page: new URL(url).origin, onlyThis: true };
    return { ...element, page: url.slice(0, MAX_ADDRESS), ...(frame !== undefined && { frame: frame.slice(0, MAX_ADDRESS) }) };
  }

  private async look({ x, y }: Point, maxHtml: number): Promise<FoundElement | null> {
    const { executionContextId: contextId } = await this.page.send<{ executionContextId: number }>('Page.createIsolatedWorld', { frameId: await this.page.mainFrameId(), worldName: WORLD });
    const expression = `(${lookAt.toString()})(${x}, ${y}, ${maxHtml})`;
    const { result, exceptionDetails } = await this.page.send<{ result: { value?: FoundElement | null }; exceptionDetails?: { exception?: { description?: string } } }>('Runtime.evaluate', { expression, contextId, returnByValue: true, silent: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? 'the page could not be read');
    return result.value ?? null;
  }
}
