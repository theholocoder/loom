export const BROWSER_PROTOTYPE_FLAG = '--loom-browser-prototype';
export const BROWSER_PROTOTYPE_CHANNEL = 'browser-prototype';

export const EMBEDDINGS = ['view', 'webview'] as const;
export type Embedding = (typeof EMBEDDINGS)[number];

export interface PrototypeEvent {
  session: number;
  log: string;
  crashed?: boolean;
  picked?: { selector: string; html: string; image: Uint8Array };
}

export interface BrowserPrototypeApi {
  url: string;
  invoke(command: string, args: object): Promise<unknown>;
  onEvent(listener: (event: PrototypeEvent) => void): () => void;
}
