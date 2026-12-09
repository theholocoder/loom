import type { BridgeCall } from '../environments/exec';

export const MAX_PAGE_BYTES = 1024 * 1024;
const MAX_PAGE_TITLE = 200;
const MAX_PAGE_IMAGE_BYTES = 25 * 1024 * 1024;
const READ_IMAGE_TIMEOUT_MS = 30_000;

const CUT_BY_OPENCODE = /… \[\d+ more chars\]$/;

export interface RenderedPage {
  title: string;
  html: string;
}

export function isRenderTool(name: string): boolean {
  return /^(?:mcp__)?loom(?:__|[_.:-])render_html$/i.test(name.trim());
}

export function renderedPage(input: string | undefined): RenderedPage | undefined {
  try {
    const { title, html } = JSON.parse(input ?? '') as { title?: unknown; html?: unknown };
    if (typeof title !== 'string' || typeof html !== 'string' || !title.trim() || !html.trim()) return undefined;
    if (Buffer.byteLength(html) > MAX_PAGE_BYTES || CUT_BY_OPENCODE.test(html)) return undefined;
    return { title: title.trim().slice(0, MAX_PAGE_TITLE), html };
  } catch {
    return undefined;
  }
}

export function inputWithoutHtml(input: string): string {
  try {
    const { title } = JSON.parse(input) as { title?: unknown };
    return JSON.stringify({ title }, null, 2);
  } catch {
    return '';
  }
}

export interface LocalImage {
  mimeType: string;
  data: string;
}

export function imageReader(request: BridgeCall, roots: string[]): (path: string) => Promise<LocalImage> {
  return (path) => request<LocalImage>('files.readImage', READ_IMAGE_TIMEOUT_MS, { path, roots });
}

export async function embedImages(html: string, read: (path: string) => Promise<LocalImage>): Promise<string> {
  const embedded = new Map<string, string>();
  let room = MAX_PAGE_IMAGE_BYTES;
  let result = '';
  let written = 0;
  for (const { start, end, path } of localImages(html)) {
    let uri = embedded.get(path);
    if (!uri) {
      const image = await read(path).catch(() => undefined);
      uri = image ? `data:${image.mimeType};base64,${image.data}` : placeholder(path);
    }
    const bytes = (uri.length * 3) / 4;
    if (bytes > room) uri = placeholder(path);
    else room -= bytes;
    embedded.set(path, uri);
    result += `${html.slice(written, start)}"${uri}"`;
    written = end;
  }
  return result + html.slice(written);
}

const SKIPPED: Array<[opening: RegExp, closing: string]> = [
  [/<!--/y, '-->'],
  [/<script[\s/>]/iy, '</script'],
  [/<style[\s/>]/iy, '</style'],
  [/<textarea[\s/>]/iy, '</textarea'],
];
const IMAGE_TAG = /<img[\s/]/iy;
const ATTRIBUTE = /[\s/]*([^\s/>=]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s>"']+))?/y;

interface LocalImageSource {
  start: number;
  end: number;
  path: string;
}

function localImages(html: string): LocalImageSource[] {
  const lower = html.toLowerCase();
  const found: LocalImageSource[] = [];
  for (let at = html.indexOf('<'); at >= 0; at = html.indexOf('<', at)) {
    const skipped = SKIPPED.find(([opening]) => matchesAt(opening, html, at));
    if (skipped) {
      const closing = lower.indexOf(skipped[1], at + 4);
      if (closing < 0) return found;
      at = closing + skipped[1].length;
    } else if (matchesAt(IMAGE_TAG, html, at)) {
      at = IMAGE_TAG.lastIndex - 1;
      let sourced = false;
      for (let attribute = attributeAt(html, at); attribute; attribute = attributeAt(html, at)) {
        at = attribute.end;
        if (sourced || attribute.name !== 'src' || attribute.value === undefined) continue;
        sourced = true;
        const path = localPath(attribute.value.replace(/^(["'])(.*)\1$/s, '$2'));
        if (path) found.push({ start: attribute.end - attribute.value.length, end: attribute.end, path });
      }
    } else {
      at++;
    }
  }
  return found;
}

function matchesAt(pattern: RegExp, html: string, at: number): boolean {
  pattern.lastIndex = at;
  return pattern.test(html);
}

function attributeAt(html: string, at: number): { name: string; value?: string; end: number } | undefined {
  ATTRIBUTE.lastIndex = at;
  const match = ATTRIBUTE.exec(html);
  return match ? { name: match[1]!.toLowerCase(), ...(match[2] === undefined ? {} : { value: match[2] }), end: ATTRIBUTE.lastIndex } : undefined;
}

function localPath(src: string): string | undefined {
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

function placeholder(path: string): string {
  const name = (path.split(/[\\/]/).at(-1) ?? path).slice(0, 60).replace(/[^\w .()-]/g, '_');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="64"><rect x=".5" y=".5" width="319" height="63" rx="8" fill="#8881" stroke="#888" stroke-dasharray="4"/><text x="160" y="28" fill="#888" font-family="system-ui,sans-serif" font-size="12" text-anchor="middle">Image not available<tspan x="160" dy="18">${name}</tspan></text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}
