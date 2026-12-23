import { quoted } from './browser-words';
import type { PageNode } from './page-tree';

export interface Referenced {
  node: number;
  what: string;
}

const NAMES_KEPT = 5_000;

export class PageRefs {
  private given = 0;
  private readonly live = new Map<string, Referenced>();
  private readonly names = new Map<string, string>();
  private readonly refOfNode = new Map<number, string>();

  refOf(node: PageNode): string {
    const known = this.refOfNode.get(node.id);
    const ref = known ?? `e${++this.given}`;
    this.refOfNode.set(node.id, ref);
    const what = node.name ? quoted(node.name) : `the ${node.role}`;
    this.live.set(ref, { node: node.id, what });
    this.names.set(ref, what);
    if (this.names.size > NAMES_KEPT) this.names.delete(this.names.keys().next().value!);
    return ref;
  }

  find(ref: string): Referenced | undefined {
    return this.live.get(ref);
  }

  readonly whatOf = (ref: string): string | undefined => this.names.get(ref);

  clear(): void {
    this.live.clear();
    this.refOfNode.clear();
  }
}
