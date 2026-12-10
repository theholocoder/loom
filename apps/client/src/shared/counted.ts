/** "1 review", "3 reviews"; with `more`, "100+ files", the Forge having listed only so many. */
export function countText(count: number, noun: string, more = false): string {
  return `${count}${more ? '+' : ''} ${count === 1 && !more ? noun : `${noun}s`}`;
}
