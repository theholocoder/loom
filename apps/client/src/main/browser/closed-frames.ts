import type { WebContents, WebFrameMain } from 'electron';
import { siteOf, type Point, type Rect } from '../../shared/browser';
import type { PageDebugger } from './page-debugger';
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
@media (forced-colors: none) and (prefers-contrast: custom) and (color-gamut: rec2020) { ${FRAMES} { visibility: hidden !important } ::view-transition { display: none !important } }`;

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
  private ruled = false;

  constructor(
    private readonly contents: WebContents,
    private readonly page: PageDebugger,
    private readonly mayUse: (site: string | undefined) => boolean,
  ) {
    contents.on('did-navigate', () => (this.ruled = false));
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

  hidden<T>(work: () => Promise<T>): Promise<T> {
    return this.allOpen ? work() : this.under(HIDDEN, work);
  }

  async outOfReach<T>(target: Point, work: () => Promise<T>): Promise<T> {
    if (this.allOpen) return work();
    await this.checkPoint(target);
    return (await this.inMainFrame(target)) ? this.under(OUT_OF_REACH, work) : work();
  }

  private async under<T>(features: { name: string; value: string }[], work: () => Promise<T>): Promise<T> {
    if (!this.ruled) await withTimeLimit(this.contents.insertCSS(RULES, { cssOrigin: 'user' }), CSS_TIMEOUT_MS);
    this.ruled = true;
    await this.page.send('Emulation.setEmulatedMedia', { features });
    try {
      await new Promise((applied) => setTimeout(applied, APPLIED_MS));
      return await work();
    } finally {
      if (!this.contents.isDestroyed()) await this.page.send('Emulation.setEmulatedMedia', { features: [] }).catch(() => undefined);
    }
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
    const [{ frameId }, main] = await Promise.all([this.nodeAt(point), this.page.mainFrameId()]);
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
