export const PICKED_ELEMENT = 'I picked this element of the page in the Browser Panel';

const BLOCK = new RegExp(String.raw`${PICKED_ELEMENT}[^\n]*\n\n<page-content id="(\w{16})">\nelement: ([^\n]*)\n[^]*?\n</page-content id="\1">\n[^\n]*(?:\n\nI haven't allowed you to use [^\n]*)?`, 'g');

export function withElementsFolded(message: string): string {
  return message.replace(BLOCK, (_block, _mark, tag: string) => `Picked in the page: \`${tag.replaceAll('`', "'")}\``);
}
