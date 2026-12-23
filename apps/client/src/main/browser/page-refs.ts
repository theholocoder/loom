import { quoted } from './browser-words';
import type { PageNode } from './page-tree';

const NAMES_KEPT = 5_000;

export class PageRefs {
  private given = 0;
  private readonly live = new Map<string, number>();
  private readonly names = new Map<string, string>();
  private readonly refOfNode = new Map<number, string>();

  refOf(node: PageNode): string {
    const known = this.refOfNode.get(node.id);
    const ref = known ?? `e${++this.given}`;
    this.refOfNode.set(node.id, ref);
    this.live.set(ref, node.id);
    this.names.set(ref, node.name ? quoted(node.name) : `the ${node.role}`);
    if (this.names.size > NAMES_KEPT) this.names.delete(this.names.keys().next().value!);
    return ref;
  }

  find(ref: string): number | undefined {
    return this.live.get(ref);
  }

  readonly whatOf = (ref: string): string | undefined => this.names.get(ref);

  clear(): void {
    this.live.clear();
    this.refOfNode.clear();
  }
}
