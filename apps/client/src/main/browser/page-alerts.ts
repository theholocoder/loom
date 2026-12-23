import type { WebContents, WebFrameMain } from 'electron';
import type { AlertAnswer } from '../../shared/browser';
import { siteOfLiveFrame } from './closed-frames';
import type { PageEvents } from './page';

const MAX_TEXT = 5_000;

const KINDS = ['alert', 'confirm', 'prompt'] as const;

interface Dialog {
  frame: WebFrameMain | null;
  dialogType: string;
  messageText: string;
  defaultPromptText: string;
}

type Answered = (accept: boolean, text: string) => void;

// Electron makes prompt() throw in a page's main frame, but not in the frames inside it.
export const PROMPT_AGAIN = `if (window === top) window.prompt = function prompt(message, preset) {
  const frame = document.createElement('iframe');
  frame.hidden = true;
  document.documentElement.append(frame);
  try {
    return frame.contentWindow.prompt(...[message, preset].slice(0, arguments.length));
  } finally {
    frame.remove();
  }
};`;

export class PageAlerts {
  private answered: Answered | undefined;
  private leaving = false;

  constructor(
    contents: WebContents,
    private readonly events: Pick<PageEvents, 'alert'>,
  ) {
    // Electron's own box can't be closed or answered from code, and it dismisses every prompt(). This private event is the only way to replace it.
    const electron = contents as unknown as NodeJS.EventEmitter;
    electron.removeAllListeners('-run-dialog');
    electron.on('-run-dialog', (dialog: Dialog, answered: Answered) => this.opened(dialog, answered));
    electron.on('-cancel-dialogs', () => this.answer({ accept: false }));
    contents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
      if (!isMainFrame || isSameDocument || !this.answered) return;
      this.leaving = true;
      this.answer({ accept: false });
    });
    contents.on('did-navigate', () => (this.leaving = false));
    contents.on('did-fail-load', (_event, _code, _description, _url, isMainFrame) => isMainFrame && (this.leaving = false));
    contents.on('render-process-gone', () => this.gone());
  }

  get open(): boolean {
    return this.answered !== undefined;
  }

  answer({ accept, text = '' }: AlertAnswer): void {
    const { answered } = this;
    this.gone();
    answered?.(accept, text);
  }

  private opened({ frame, dialogType, messageText, defaultPromptText }: Dialog, answered: Answered): void {
    const kind = KINDS.find((known) => known === dialogType);
    if (!kind || this.leaving) return answered(false, '');
    this.answered = answered;
    const site = frame ? siteOfLiveFrame(frame) : undefined;
    this.events.alert({ kind, text: messageText.slice(0, MAX_TEXT), ...(kind === 'prompt' && { preset: defaultPromptText.slice(0, MAX_TEXT) }), ...(site !== undefined && { site }) });
  }

  private gone(): void {
    if (!this.answered) return;
    this.answered = undefined;
    this.events.alert(undefined);
  }
}
