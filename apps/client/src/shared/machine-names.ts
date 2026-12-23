export const MAX_MACHINE_NAME = 60;

export function machineName(text: string): string {
  return text
    .replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Zl}\p{Zp}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_MACHINE_NAME)
    .trim();
}
