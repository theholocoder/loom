const DETAILS = '\n\nDetails:\n';

export function withDetails(message: string, details: string | undefined): string {
  const raw = details?.trim();
  return raw ? `${message}${DETAILS}${raw}` : message;
}

export function splitDetails(text: string): { message: string; details?: string } {
  const at = text.indexOf(DETAILS);
  return at < 0 ? { message: text } : { message: text.slice(0, at), details: text.slice(at + DETAILS.length) };
}

export class UserError extends Error {
  readonly expected = true;
}

export function isExpected(error: unknown): boolean {
  for (let at = error, depth = 0; at instanceof Error && depth < 10; at = at.cause, depth++) {
    if ((at as { expected?: unknown }).expected === true) return true;
  }
  return false;
}
