import type { WebContents, WebFrameMain } from 'electron';
import { siteOf, type Point, type Rect } from '../../shared/browser';
import type { PageDebugger } from './page-debugger';
import { PageMoved } from './page-tree';
import { withTimeLimit } from './time-limit';

const ELEMENT = 1;
const CSS_TIMEOUT_MS = 5_000;
const APPLIED_MS = 60;
const FRAMES = 'iframe, frame, object, embed, fencedframe';
const STILL = 'transition: none !important; animation: none !important;';

// Chromium never takes a user style sheet out again, so its rules wait for a state no display is in: a custom contrast without forced colours.
const OUT_OF_REACH = [
  { name: 'forced-colors', value: 'none' },
  { name: 'prefers-contrast', value: 'custom' },
];
const HIDDEN = [...OUT_OF_REACH, { name: 'color-gamut', value: 'rec2020' }];
const RULES = `
@media (forced-colors: none) and (prefers-contrast: custom) { ${FRAMES} { pointer-events: none !important; ${STILL} } }
@media (forced-colors: none) and (prefers-contrast: custom) and (color-gamut: rec2020) { ${FRAMES} { visibility: hidden !important } ${['', '-group(*)', '-image-pair(*)', '-old(*)', '-new(*)'].map((part) => `::view-transition${part}`).join(', ')} { display: none !important; ${STILL} } }`;

interface DomNode {
  nodeType: number;
  nodeName: string;
  backendNodeId: number;
  frameId?: string;
  documentURL?: string;
  contentDocument?: DomNode;
  children?: DomNode[];
  shadowRoots?: DomNode[];
}

export function allFramesOpen(contents: WebContents, mayUse: (site: string | undefined) => boolean): boolean {
  return contents.mainFrame.framesInSubtree.every((frame) => mayUse(siteOfLiveFrame(frame)));
}

export class ClosedFrame extends Error {
  constructor(site: string | undefined) {
    super(`this lands in a frame of ${site ?? 'another site'}, which the user hasn't allowed you to use. To use that site, open it with browser_open: Loom asks them`);
  }
}

export class ClosedFrames {
  private documents = 0;
  private ruled: number | undefined;

  constructor(
    private readonly contents: WebContents,
    private readonly page: PageDebugger,
    private readonly mayUse: (site: string | undefined) => boolean,
  ) {
    contents.on('did-navigate', () => this.documents++);
  }

  async areas(): Promise<Rect[]> {
    if (this.allOpen) return [];
    const { root } = await this.page.send<{ root: DomNode }>('DOM.getDocument', { depth: -1, pierce: true });
    const areas: Rect[] = [];
    for (const owner of this.closedOwners(root)) {
      const { quads } = await this.page.send<{ quads: number[][] }>('DOM.getContentQuads', { backendNodeId: owner }).catch(noArea);
      areas.push(...quads.map(boundsOf));
    }
    return areas;
  }

  async hidden<T>(work: () => Promise<T>): Promise<T> {
    if (!this.allOpen) return this.under(HIDDEN, work);
    const done = await work();
    return this.allOpen ? done : this.under(HIDDEN, work);
  }

  async outOfReach<T>(points: Point[], work: () => Promise<T>): Promise<T> {
    for (const point of points) await this.checkPoint(point);
    const inMain = await Promise.all(points.map((point) => this.inMainFrame(point)));
    if (inMain.every(Boolean)) return this.under(OUT_OF_REACH, work);
    if (!this.allOpen) throw new Error("this is inside a frame, in a page that also holds a frame of a site the user hasn't allowed you to use. Open this frame's own address with browser_open to use it");
    return work();
  }

  private async under<T>(features: { name: string; value: string }[], work: () => Promise<T>): Promise<T> {
    const { documents } = this;
    if (this.ruled !== documents) await withTimeLimit(this.contents.insertCSS(RULES, { cssOrigin: 'user' }), CSS_TIMEOUT_MS);
    this.checkSame(documents);
    this.ruled = documents;
    await this.page.send('Emulation.setEmulatedMedia', { features });
    try {
      await new Promise((applied) => setTimeout(applied, APPLIED_MS));
      this.checkSame(documents);
      const done = await work();
      this.checkSame(documents);
      return done;
    } finally {
      if (!this.contents.isDestroyed()) await this.page.send('Emulation.setEmulatedMedia', { features: [] }).catch(() => undefined);
    }
  }

  get document(): number {
    return this.documents;
  }

  checkSame(document: number): void {
    if (document !== this.documents) throw new PageMoved('the page changed while Loom used it. Read it again before you go on');
  }

  async checkPoint(point: Point): Promise<void> {
    if (this.allOpen) return;
    const { backendNodeId, frameId } = await this.nodeAt(point);
    const { node } = await this.page.send<{ node: DomNode }>('DOM.describeNode', { backendNodeId, pierce: true });
    if (holdsFrame(node) && !node.contentDocument) throw new ClosedFrame(undefined);
    const site = await this.page.siteOfFrame(frameId);
    if (!this.mayUse(site)) throw new ClosedFrame(site);
  }

  private async inMainFrame(point: Point): Promise<boolean> {
    const main = await this.page.mainFrameId();
    const { frameId } = await this.nodeAt(point).catch((error: Error) => {
      if (/no node found/i.test(error.message)) return { frameId: main };
      throw error;
    });
    return frameId === main;
  }

  private async nodeAt({ x, y }: Point): Promise<{ backendNodeId: number; frameId: string }> {
    const { cssLayoutViewport: shown } = await this.page.send<{ cssLayoutViewport: { pageX: number; pageY: number } }>('Page.getLayoutMetrics');
    const at = { x: Math.round(x + shown.pageX), y: Math.round(y + shown.pageY), includeUserAgentShadowDOM: true };
    return this.page.send('DOM.getNodeForLocation', at);
  }

  checkKeyboard(): void {
    const { focusedFrame } = this.contents;
    if (!focusedFrame) return;
    const site = siteOfLiveFrame(focusedFrame);
    if (!this.mayUse(site)) throw new ClosedFrame(site);
  }

  private get allOpen(): boolean {
    return allFramesOpen(this.contents, this.mayUse);
  }

  private closedOwners(root: DomNode): number[] {
    const owners: number[] = [];
    for (const pending = [{ node: root, site: siteOf(root.documentURL ?? '') }]; pending.length; ) {
      const { node, site } = pending.pop()!;
      const inside = node.contentDocument;
      if (holdsFrame(node)) {
        const own = inside && (siteOf(inside.documentURL ?? '') ?? site);
        if (inside && this.mayUse(own)) pending.push({ node: inside, site: own });
        else owners.push(node.backendNodeId);
      }
      for (const child of [...(node.children ?? []), ...(node.shadowRoots ?? [])]) pending.push({ node: child, site });
    }
    return owners;
  }
}

// Chromium also gives a document's own <html> the id of the frame it is in.
const holdsFrame = ({ nodeType, nodeName, frameId }: DomNode) => nodeType === ELEMENT && frameId !== undefined && nodeName !== 'HTML';

function siteOfLiveFrame(frame: WebFrameMain): string | undefined {
  return siteOf(frame.origin) ?? siteOf(frame.url) ?? (frame.parent ? siteOfLiveFrame(frame.parent) : undefined);
}

function boundsOf(quad: number[]): Rect {
  const [xs, ys] = [quad.filter((_, i) => i % 2 === 0), quad.filter((_, i) => i % 2 === 1)];
  const [x, y] = [Math.min(...xs), Math.min(...ys)];
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

const noArea = (error: Error): { quads: number[][] } => {
  if (/could not compute content quads|does not have a layout object/i.test(error.message)) return { quads: [] };
  throw error;
};
