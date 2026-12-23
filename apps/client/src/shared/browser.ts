import { UserError } from './errors';

export type BrowserProblem = { kind: 'crashed' } | { kind: 'closed' } | { kind: 'unreachable'; why: string };

export type Control = 'agent' | 'user';

export interface BrowserPage {
  url: string;
  title: string;
  loading: boolean;
  control: Control;
  acting?: string;
  problem?: BrowserProblem;
}

export interface Point {
  x: number;
  y: number;
}

export interface Rect extends Point {
  width: number;
  height: number;
}

export const BROWSER_OVERLAY = 'loom-browser-overlay';

export const ONLY_WEB_ADDRESSES = 'The browser only opens http and https addresses.';

const SCHEME = /^[a-z][a-z0-9+.-]*:(?!\d)/i;
const IPV4 = /^\d+\.\d+\.\d+\.\d+$/;

export function siteOf(address: string): string | undefined {
  if (!URL.canParse(address)) return undefined;
  const { protocol, hostname } = new URL(address);
  if (protocol !== 'http:' && protocol !== 'https:') return undefined;
  return hostname.replace(/\.$/, '');
}

export function siteSaid(site: string | undefined): string {
  return site !== undefined && site.length <= 100 && /^[a-z0-9.:[\]-]+$/.test(site) ? site : 'another site';
}

export function isSite(value: unknown): value is string {
  return typeof value === 'string' && siteOf(`https://${value}`) === value;
}

export function isLocalSite(site: string): boolean {
  return site === 'localhost' || site.endsWith('.localhost') || site === '[::1]' || (IPV4.test(site) && site.startsWith('127.'));
}

export function addressOf(typed: string): string {
  const text = typed.trim();
  if (!text) throw new UserError('Type an address, such as localhost:3000.');
  if (/^:?\d+$/.test(text)) return checkedAddress(`http://localhost:${text.replace(':', '')}`);
  return checkedAddress(SCHEME.test(text) ? text : `${plainHttp(text) ? 'http' : 'https'}://${text}`);
}

function plainHttp(text: string): boolean {
  const [host = ''] = text.split(/[/?#]/);
  return /:\d+$/.test(host) || !host.includes('.') || IPV4.test(host) || host.endsWith('.localhost');
}

function checkedAddress(address: string): string {
  if (/^https?:/i.test(address) && !URL.canParse(address)) throw new UserError(`"${address}" isn't an address.`);
  if (siteOf(address) === undefined) throw new UserError(ONLY_WEB_ADDRESSES);
  return new URL(address).href;
}
