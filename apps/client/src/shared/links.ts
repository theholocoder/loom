export const releaseNotesUrl = (version: string) => `https://github.com/theholocoder/loom/releases/tag/v${version}`;

export function isWebLink(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const { protocol } = new URL(url);
  return protocol === 'https:' || protocol === 'http:';
}
