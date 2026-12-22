import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import { gfm } from 'micromark-extension-gfm';

type MarkdownNode = ReturnType<typeof fromMarkdown> | ReturnType<typeof fromMarkdown>['children'][number];

export interface MarkdownBlocks {
  text: string;
  closed: string[];
  closedLength: number;
  closedDefinitions: string[];
  open: string[];
  openDefinitions: string[];
  indivisible: boolean;
}

export const NO_BLOCKS: MarkdownBlocks = { text: '', closed: [], closedLength: 0, closedDefinitions: [], open: [], openDefinitions: [], indivisible: false };

// micromark ends a line at a lone carriage return, and drops a byte order mark only where the text starts.
const READ_BY_POSITION = /\r[^\n]|\ufeff/;

export function growBlocks(before: MarkdownBlocks, text: string): MarkdownBlocks {
  if (text === before.text) return before;
  const known = text.startsWith(before.text) ? before : NO_BLOCKS;
  if (known.indivisible) return { ...known, text, open: [text] };

  const whole = { ...NO_BLOCKS, text, open: [text], indivisible: true };
  if (READ_BY_POSITION.test(text)) return whole;

  const tail = text.slice(known.closedLength);
  const { children } = fromMarkdown(tail, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] });
  if (children.some(tiesBlocksTogether)) return whole;

  const lineStart = (node: MarkdownNode) => tail.lastIndexOf('\n', node.position!.start.offset!) + 1;
  const starts = children.flatMap((node, at) => (at === 0 ? [0] : standsAlone(children[at - 1]!, tail.slice(0, lineStart(node))) ? [lineStart(node)] : []));
  const blocks = starts.map((start, at) => (at === starts.length - 1 ? tail.slice(start) : tail.slice(start, starts[at + 1]).replace(/(\r?\n)[ \t\r\n]*$/, '$1')));
  const completeLines = tail.lastIndexOf('\n') + 1;
  const openAt = Math.max(starts.findLastIndex((start) => start < completeLines), 0);
  const openStart = starts[openAt] ?? 0;
  const definitions = (closed: boolean) => definitionsIn(children.filter((node) => lineStart(node) < openStart === closed), tail);
  return {
    text,
    closed: [...known.closed, ...blocks.slice(0, openAt)],
    closedLength: known.closedLength + openStart,
    closedDefinitions: [...known.closedDefinitions, ...definitions(true)],
    open: blocks.slice(openAt),
    openDefinitions: definitions(false),
    indivisible: false,
  };
}

export function blockTexts({ closed, open, closedDefinitions, openDefinitions }: MarkdownBlocks): string[] {
  const defined = [...closedDefinitions, ...openDefinitions].map((definition) => `${definition}\n\n`).join('');
  return [...closed, ...open].map((block) => (defined && block.includes('[') ? defined + block : block));
}

function definitionsIn(nodes: MarkdownNode[], source: string): string[] {
  return nodes.flatMap((node) => (node.type === 'definition' ? [source.slice(node.position!.start.offset, node.position!.end.offset)] : []));
}

// micromark reads a block differently when it interrupts a paragraph, and still does after indented code and a blank line.
function standsAlone(previous: MarkdownNode, before: string): boolean {
  const indentedCode = previous.type === 'code' && !/[`~]/.test(before[previous.position!.start.offset!]!);
  return !indentedCode && /\n[ \t]*\r?\n$/.test(before);
}

function tiesBlocksTogether(node: MarkdownNode): boolean {
  if (node.type === 'footnoteDefinition') return true;
  return 'children' in node && node.children.some((child) => child.type === 'definition' || tiesBlocksTogether(child));
}
