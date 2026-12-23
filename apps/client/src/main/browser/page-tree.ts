export interface PageNode {
  id: number;
  role: string;
  name: string;
  depth: number;
  value?: string;
  states?: string[];
}

export interface PageFrame {
  url: string;
  owner?: number;
  nodes: PageNode[];
}

export class PageMoved extends Error {}

export interface AxNode {
  nodeId: string;
  parentId?: string;
  childIds?: string[];
  ignored?: boolean;
  backendDOMNodeId?: number;
  role?: { value?: unknown };
  name?: { value?: unknown };
  value?: { value?: unknown };
  properties?: { name: string; value: { value?: unknown } }[];
}

const TEXT_ROLE = 'StaticText';
const LEFT_OUT = new Set(['InlineTextBox', 'none', 'RootWebArea', 'LineBreak', 'ListMarker']);
const ONLY_NAMED = new Set(['generic', 'paragraph', 'group', 'Section', 'LayoutTable', 'LayoutTableRow', 'LayoutTableCell']);
const FLAGS = new Set(['focused', 'disabled', 'required', 'readonly', 'selected', 'modal', 'multiline']);
const SAID_WITH_VALUE = new Set(['checked', 'pressed', 'expanded', 'level', 'invalid']);

export function nodesOf(tree: AxNode[]): PageNode[] {
  const byId = new Map(tree.map((node) => [node.nodeId, node]));
  const nodes: PageNode[] = [];
  const pending = tree.filter((node) => node.parentId === undefined || !byId.has(node.parentId)).reverse().map((node) => ({ node, depth: 0, within: '' }));
  while (pending.length) {
    const { node, depth, within } = pending.pop()!;
    const role = String(node.role?.value ?? '');
    const name = squeezed(node.name?.value);
    const kept = isKept(node, role, name) && !(role === TEXT_ROLE && within.includes(name));
    if (kept) nodes.push(nodeOf(node, role, name, depth));
    const inside = { depth: kept ? depth + 1 : depth, within: kept ? `${name} ${squeezed(node.value?.value)}` : within };
    for (const childId of [...(node.childIds ?? [])].reverse()) {
      const child = byId.get(childId);
      if (child) pending.push({ node: child, ...inside });
    }
  }
  return nodes;
}

function isKept(node: AxNode, role: string, name: string): boolean {
  if (node.ignored || node.backendDOMNodeId === undefined || LEFT_OUT.has(role)) return false;
  return name !== '' || !(role === TEXT_ROLE || ONLY_NAMED.has(role));
}

function nodeOf(node: AxNode, role: string, name: string, depth: number): PageNode {
  const value = squeezed(node.value?.value);
  const states = (node.properties ?? []).flatMap(({ name: property, value: { value: held } }) => {
    if (FLAGS.has(property)) return held === true ? [property] : [];
    if (!SAID_WITH_VALUE.has(property) || held === undefined || held === 'false' || (property === 'invalid' && held === false)) return [];
    return [`${property}=${String(held)}`];
  });
  return { id: node.backendDOMNodeId!, role, name, depth, ...(value && value !== name && { value }), ...(states.length && { states }) };
}

function squeezed(value: unknown): string {
  return value === undefined || value === null ? '' : String(value).replace(/\s+/g, ' ').trim();
}

const MAX_NAME = 500;
const quoted = (text: string) => JSON.stringify(text.length > MAX_NAME ? `${text.slice(0, MAX_NAME)}…` : text);

export function linesOf([main, ...frames]: PageFrame[], refOf: (node: PageNode) => string): string[] {
  const byOwner = new Map(frames.map((frame) => [frame.owner, frame]));
  const lines: string[] = [];
  const write = (frame: PageFrame, indent: number) => {
    byOwner.delete(frame.owner);
    for (const node of frame.nodes) {
      const at = indent + node.depth;
      const dash = `${'  '.repeat(at)}- `;
      if (node.role === TEXT_ROLE) {
        lines.push(`${dash}text ${quoted(node.name)}`);
        continue;
      }
      const inner = byOwner.get(node.id);
      const said = [node.role, node.name && quoted(node.name), node.value !== undefined && `value=${quoted(node.value)}`, ...(node.states ?? []), inner && `from ${quoted(inner.url)}`, `[ref=${refOf(node)}]`];
      lines.push(dash + said.filter(Boolean).join(' '));
      if (inner) write(inner, at + 1);
      else if (node.role === 'Iframe') lines.push(`${'  '.repeat(at + 1)}- (a frame of another site: Loom doesn't read what is in it)`);
    }
  };
  if (main) write(main, 0);
  return lines;
}
