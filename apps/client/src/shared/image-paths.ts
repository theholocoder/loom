export function localImagePath(src: string): string | undefined {
  const decoded = src
    .trim()
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&amp;/gi, '&');
  if (!decoded || decoded.startsWith('#') || decoded.startsWith('//')) return undefined;
  if (/^file:/i.test(decoded)) return fileUrlPath(decoded);
  if (/^[a-z][a-z0-9+.-]+:/i.test(decoded)) return undefined;
  return percentDecoded(decoded);
}

function percentDecoded(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

function fileUrlPath(url: string): string | undefined {
  try {
    return decodeURIComponent(new URL(url).pathname).replace(/^\/([a-z]:)/i, '$1');
  } catch {
    return undefined;
  }
}
