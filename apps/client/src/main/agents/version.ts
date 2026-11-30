export function parseVersion(text: string): [number, number, number] | undefined {
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(text);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : undefined;
}

export function isOlder([a1, a2, a3]: [number, number, number], minimum: string): boolean {
  const [b1, b2, b3] = parseVersion(minimum)!;
  return (a1 - b1 || a2 - b2 || a3 - b3) < 0;
}
