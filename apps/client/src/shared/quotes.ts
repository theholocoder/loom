import { plainText } from './plain-text';

const REPLY_EXCERPT_LENGTH = 200;
const REPLYING = 'Replying to your message:';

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
  return [REPLYING, '', ...markdownQuote(excerpt), '', prompt.trim()].join('\n').trimEnd();
}

export function withoutReplyQuote(prompt: string): string {
  if (!prompt.startsWith(`${REPLYING}\n\n>`)) return prompt;
  const lines = prompt.split('\n').slice(2);
  const quoted = lines.findIndex((line) => !line.startsWith('>'));
  return quoted === -1 ? prompt : lines.slice(quoted).join('\n').trim();
}
