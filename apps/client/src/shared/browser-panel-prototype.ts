export const BROWSER_PROTOTYPE_FLAG = '--loom-browser-prototype';
export const BROWSER_PROTOTYPE_CHANNEL = 'browser-prototype';
export const BROWSER_OVERLAY = 'browser-prototype-overlay';

export type Control = 'agent' | 'user';

export interface PageState {
  session: number;
  url: string;
  control: Control;
  acting?: string;
  picking: boolean;
  hovered: boolean;
  gone?: 'crashed' | 'closed';
}

export interface Wheel {
  x: number;
  y: number;
  deltaX: number;
  deltaY: number;
}

export interface PickedElement {
  session: number;
  url: string;
  selector: string;
  html: string;
  image: Uint8Array;
}

export type PrototypeEvent = { state: PageState } | { picked: PickedElement };

export interface BrowserPrototypeApi {
  url: string;
  invoke(command: string, args: object): Promise<unknown>;
  onEvent(listener: (event: PrototypeEvent) => void): () => void;
}
