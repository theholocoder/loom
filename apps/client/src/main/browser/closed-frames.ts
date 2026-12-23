import type { WebContents, WebFrameMain } from 'electron';
import { siteOf, type Point, type Rect } from '../../shared/browser';
import type { PageDebugger } from './page-debugger';

const ELEMENT = 1;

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

export class ClosedFrame extends Error {
  constructor(site: string | undefined) {
    super(`this lands in a frame of ${site ?? 'another site'}, which the user hasn't allowed you to use. To use that site, open it with browser_open: Loom asks them`);
  }
}

export class ClosedFrames {
  constructor(
    private readonly contents: WebContents,
    private readonly page: PageDebugger,
    private readonly mayUse: (site: string | undefined) => boolean,
  ) {}

  async areas(): Promise<Rect[]> {
    if (this.allOpen()) return [];
    const { root } = await this.page.send<{ root: DomNode }>('DOM.getDocument', { depth: -1, pierce: true });
    const areas: Rect[] = [];
    for (const owner of this.closedOwners(root)) {
      const { quads } = await this.page.send<{ quads: number[][] }>('DOM.getContentQuads', { backendNodeId: owner }).catch(noArea);
      areas.push(...quads.map(boundsOf));
    }
    return areas;
  }

  async checkPoint({ x, y }: Point): Promise<void> {
    if (this.allOpen()) return;
    const { cssLayoutViewport: shown } = await this.page.send<{ cssLayoutViewport: { pageX: number; pageY: number } }>('Page.getLayoutMetrics');
    const at = { x: Math.round(x + shown.pageX), y: Math.round(y + shown.pageY), includeUserAgentShadowDOM: true };
    const { backendNodeId, frameId } = await this.page.send<{ backendNodeId: number; frameId: string }>('DOM.getNodeForLocation', at);
    const { node } = await this.page.send<{ node: DomNode }>('DOM.describeNode', { backendNodeId, pierce: true });
    if (holdsFrame(node) && !node.contentDocument) throw new ClosedFrame(undefined);
    const site = await this.page.siteOfFrame(frameId);
    if (!this.mayUse(site)) throw new ClosedFrame(site);
  }

  checkKeyboard(): void {
    const { focusedFrame } = this.contents;
    if (!focusedFrame) return;
    const site = siteOfLiveFrame(focusedFrame);
    if (!this.mayUse(site)) throw new ClosedFrame(site);
  }

  private allOpen(): boolean {
    return this.contents.mainFrame.framesInSubtree.every((frame) => this.mayUse(siteOfLiveFrame(frame)));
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
