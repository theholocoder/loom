import { diffCommentRange, isConversationComment, isElementComment, type ConversationComment, type DiffComment, type MessageComment } from '../../shared/api';
import { markdownQuote } from '../../shared/quotes';
import { checkElement, elementBlock, type NamedPicture } from './picked-element-prompt';

export function diffCommentBlocks(comments: MessageComment[] | undefined, pictures: NamedPicture[] = []): string[] {
  return checkComments(comments).map((comment) => {
    if (isElementComment(comment)) return elementBlock(comment.element, pictures.find(({ element }) => element === comment.element)?.picture.name);
    return isConversationComment(comment) ? quoteBlock(comment) : commentBlock(comment);
  });
}

function checkComments(comments: MessageComment[] | undefined): MessageComment[] {
  if (comments === undefined) return [];
  if (!Array.isArray(comments)) throw new Error('Comments must be a list.');
  for (const comment of comments) {
    if (typeof comment !== 'object' || comment === null) throw new Error('A comment must be on the diff or on the conversation.');
    if (isElementComment(comment)) {
      checkElement(comment.element);
      continue;
    }
    if (isConversationComment(comment)) {
      if (typeof comment.note !== 'string' || !comment.note.trim()) throw new Error('A comment needs a note.');
      if (typeof comment.quote !== 'string' || !comment.quote.trim()) throw new Error('A comment on the conversation needs what it quotes.');
      continue;
    }
    const { path, start, end, lines, note } = comment;
    if (typeof path !== 'string' || !path || !Number.isInteger(start) || !Number.isInteger(end) || !Array.isArray(lines) || !lines.every((l) => typeof l === 'string')) {
      throw new Error('A diff comment needs a path, a range and its lines.');
    }
    if (typeof note !== 'string' || !note.trim()) throw new Error('A diff comment needs a note.');
  }
  return comments;
}

function commentBlock(comment: DiffComment): string {
  const longest = Math.max(0, ...comment.lines.map((line) => Math.max(0, ...[...line.matchAll(/`+/g)].map((m) => m[0].length))));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return [`Comment on \`${diffCommentRange(comment)}\`:`, '', `${fence}diff`, ...comment.lines, fence, '', comment.note.trim()].join('\n');
}

function quoteBlock({ quote, note }: ConversationComment): string {
  return ['Comment on this part of the conversation:', '', ...markdownQuote(quote), '', note.trim()].join('\n');
}
