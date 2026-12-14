const REPLY_EXCERPT_LENGTH = 200;

export function markdownQuote(text: string): string[] {
  return text
    .trim()
    .split('\n')
    .map((line) => (line.trim() ? `> ${line.trimEnd()}` : '>'));
}

export function replyExcerpt(message: string): string {
  const text = message.trim();
  if (text.length <= REPLY_EXCERPT_LENGTH) return text;
  const cut = text.slice(0, REPLY_EXCERPT_LENGTH + 1);
  const end = cut.search(/\s\S*$/);
  return `${(end > 0 ? cut.slice(0, end) : cut.slice(0, REPLY_EXCERPT_LENGTH)).replace(/[\s,;:]+$/, '')}…`;
}

export function replyPrompt(excerpt: string, prompt: string): string {
  return ['Replying to your message:', '', ...markdownQuote(excerpt), '', prompt.trim()].join('\n').trimEnd();
}
