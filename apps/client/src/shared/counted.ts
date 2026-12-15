export function countText(count: number, noun: string, more = false): string {
  return `${count}${more ? '+' : ''} ${count === 1 && !more ? noun : `${noun}s`}`;
}
