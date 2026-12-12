export function checkTrueOrFalse(value: unknown, what: string): asserts value is boolean {
  if (typeof value !== 'boolean') throw new Error(`${what} must be true or false.`);
}
