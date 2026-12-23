import type { Rect } from '../../shared/browser';

export interface PageEvents {
  navigated(url: string): void;
  titled(title: string): void;
  loading(loading: boolean): void;
  unreachable(why: string): void;
  crashed(): void;
  closed(): void;
}

export interface Page {
  load(url: string): void;
  reload(): void;
  place(rect: Rect | undefined, visible: boolean): void;
  still(): Promise<Uint8Array>;
  close(): void;
}

export interface PageEngine {
  open(events: PageEvents): Page;
  clearData(): Promise<void>;
}
