import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import { gfm } from 'micromark-extension-gfm';

type MarkdownNode = ReturnType<typeof fromMarkdown> | ReturnType<typeof fromMarkdown>['children'][number];

/**
 * What Markdown `text` says, as plain text, read as the conversation renders
 * it: no heading marks, table pipes, emphasis, code ticks or link targets, and
 * code as it is. Blocks and table cells are kept apart by a line break.
 */
export function plainText(text: string): string {
  return said(fromMarkdown(text, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] }));
}

/** What a Markdown node says: its text, or its children's, a block's on a line of its own. */
function said(node: MarkdownNode): string {
  switch (node.type) {
    case 'text':
    case 'inlineCode':
    case 'code':
      return node.value;
    case 'image':
      return node.alt ?? '';
    case 'html':
    case 'definition':
    case 'footnoteDefinition':
    case 'thematicBreak':
      return '';
    case 'break':
      return '\n';
  }
  if (!('children' in node)) return '';
  const inline = node.type === 'paragraph' || node.type === 'heading' || node.type === 'tableCell' || node.type === 'link' || node.type === 'linkReference' || node.type === 'emphasis' || node.type === 'strong' || node.type === 'delete';
  return (node.children as MarkdownNode[]).map(said).join(inline ? '' : '\n');
}
