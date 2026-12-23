import type { Rect } from '../../shared/browser';
import type { PageError } from './page-errors';
import type { PageFrame } from './page-tree';

export interface PageSize {
  width: number;
  height: number;
}

export interface PageEvents {
  navigated(url: string, to: { sameDocument: boolean }): void;
  titled(title: string): void;
  loading(loading: boolean): void;
  unreachable(why: string): void;
  crashed(): void;
  closed(): void;
  failed(error: PageError): void;
  failuresLost(): void;
  alert(message: string | undefined): void;
}

export interface Page {
  load(url: string): Promise<void>;
  reload(): void;
  place(rect: Rect | undefined, visible: boolean): void;
  still(): Promise<Uint8Array>;
  close(): void;
  size(): PageSize;
  read(): Promise<PageFrame[]>;
  screenshot(): Promise<Uint8Array>;
}

export interface PageEngine {
  open(events: PageEvents): Page;
  clearData(): Promise<void>;
}
