import type { PageNode } from './page-tree';

export interface Referenced {
  node: number;
  what: string;
}

const MAX_WHAT = 60;

export class PageRefs {
  private given = 0;
  private readonly live = new Map<string, Referenced>();
  private readonly refOfNode = new Map<number, string>();

  refOf(node: PageNode): string {
    const known = this.refOfNode.get(node.id);
    const ref = known ?? `e${++this.given}`;
    this.refOfNode.set(node.id, ref);
    this.live.set(ref, { node: node.id, what: whatOf(node) });
    return ref;
  }

  find(ref: string): Referenced | undefined {
    return this.live.get(ref);
  }

  clear(): void {
    this.live.clear();
    this.refOfNode.clear();
  }
}

function whatOf({ role, name }: PageNode): string {
  if (!name) return role;
  return `“${name.length > MAX_WHAT ? `${name.slice(0, MAX_WHAT)}…` : name}”`;
}
