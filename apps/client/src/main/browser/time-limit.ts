export class PageLate extends Error {}

export class PageBusy extends Error {}

export function withTimeLimit<T>(work: Promise<T>, ms: number, late: () => Error = () => new PageLate("the page didn't answer")): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(late()), ms)));
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}
