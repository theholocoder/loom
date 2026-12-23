import { localImagePath } from '../../shared/image-paths';
import type { BridgeCall } from '../environments/exec';
import { READ_FILE_TIMEOUT_MS } from './local-files';
import { loomToolOf } from './loom-tool-name';

export const MAX_PAGE_BYTES = 1024 * 1024;
const MAX_PAGE_TITLE = 200;
const MAX_PAGE_IMAGE_BYTES = 25 * 1024 * 1024;

const CUT_BY_OPENCODE = /… \[\d+ more chars\]$/;

export interface RenderedPage {
  title: string;
  html: string;
}

export interface PageFile {
  title: string;
  path: string;
}

export type AskedPage = RenderedPage | PageFile;

export function isRenderTool(name: string): boolean {
  return loomToolOf(name) === 'render_html';
}

export function askedPageIn(input: string | undefined): AskedPage | undefined {
  try {
    return askedPage(JSON.parse(input ?? '') as Record<string, unknown>);
  } catch {
    return undefined;
  }
}

export function askedPage(args: Record<string, unknown>): AskedPage | undefined {
  const [title, html, path] = [args.title, args.html, args.path].map((value) => (typeof value === 'string' && value.trim() ? value : undefined));
  if (!title || (html && path)) return undefined;
  const shownTitle = title.trim().slice(0, MAX_PAGE_TITLE);
  if (path) return { title: shownTitle, path: path.trim() };
  if (!html || Buffer.byteLength(html) > MAX_PAGE_BYTES || CUT_BY_OPENCODE.test(html)) return undefined;
  return { title: shownTitle, html };
}

export function inputWithoutHtml(input: string): string {
  try {
    const { title, path } = JSON.parse(input) as { title?: unknown; path?: unknown };
    return JSON.stringify({ title, path }, null, 2);
  } catch {
    return '';
  }
}

export interface LocalImage {
  mimeType: string;
  data: string;
}

export function imageReader(request: BridgeCall, roots: string[]): (path: string) => Promise<LocalImage> {
  return (path) => request<LocalImage>('files.readImage', READ_FILE_TIMEOUT_MS, { path, roots });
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

const SKIPPED: Array<[opening: RegExp, closing: RegExp]> = [
  [/<!--/y, /-->/g],
  [/<script[\s/>]/iy, /<\/script/gi],
  [/<style[\s/>]/iy, /<\/style/gi],
  [/<textarea[\s/>]/iy, /<\/textarea/gi],
];
const IMAGE_TAG = /<img[\s/]/iy;
const ATTRIBUTE = /[\s/]*([^\s/>=]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s>"']+))?/y;

interface LocalImageSource {
  start: number;
  end: number;
  path: string;
}

function localImages(html: string): LocalImageSource[] {
  const found: LocalImageSource[] = [];
  for (let at = html.indexOf('<'); at >= 0; at = html.indexOf('<', at)) {
    const skipped = SKIPPED.find(([opening]) => matchesAt(opening, html, at));
    if (skipped) {
      const closing = skipped[1];
      closing.lastIndex = at + 4;
      if (!closing.test(html)) return found;
      at = closing.lastIndex;
    } else if (matchesAt(IMAGE_TAG, html, at)) {
      at = IMAGE_TAG.lastIndex - 1;
      let sourced = false;
      for (let attribute = attributeAt(html, at); attribute; attribute = attributeAt(html, at)) {
        at = attribute.end;
        if (sourced || attribute.name !== 'src' || attribute.value === undefined) continue;
        sourced = true;
        const path = localImagePath(attribute.value.replace(/^(["'])(.*)\1$/s, '$2'));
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

function placeholder(path: string): string {
  const name = (path.split(/[\\/]/).at(-1) ?? path).slice(0, 60).replace(/[^\w .()-]/g, '_');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="64"><rect x=".5" y=".5" width="319" height="63" rx="8" fill="#8881" stroke="#888" stroke-dasharray="4"/><text x="160" y="28" fill="#888" font-family="system-ui,sans-serif" font-size="12" text-anchor="middle">Image not available<tspan x="160" dy="18">${name}</tspan></text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}
