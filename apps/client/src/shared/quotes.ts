import { plainText } from './plain-text';

const REPLY_EXCERPT_LENGTH = 200;

export function markdownQuote(text: string): string[] {
  return text
    .trim()
    .split('\n')
    .map((line) => (line.trim() ? `> ${line.trimEnd()}` : '>'));
}

export function replyExcerpt(message: string): string {
  const text = plainText(message).replace(/\s+/g, ' ').trim();
  const chars = Array.from(text);
  if (chars.length <= REPLY_EXCERPT_LENGTH) return text;
  const cut = chars.slice(0, REPLY_EXCERPT_LENGTH + 1).join('');
  const end = cut.search(/\s\S*$/);
  const head = end >= REPLY_EXCERPT_LENGTH / 2 ? cut.slice(0, end) : chars.slice(0, REPLY_EXCERPT_LENGTH).join('');
  return `${head.replace(/[\s,;:]+$/, '')}…`;
}

export function replyPrompt(excerpt: string, prompt: string): string {
  return ['Replying to your message:', '', ...markdownQuote(excerpt), '', prompt.trim()].join('\n').trimEnd();
}
