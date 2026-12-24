import type { WebContents, WebFrameMain } from 'electron';
import type { AlertAnswer } from '../../shared/browser';
import { siteOfLiveFrame } from './closed-frames';
import type { AlertSaid, PageEvents } from './page';

const MAX_TEXT = 5_000;
const REFUSED_BEFORE_HELD = 20;

const KINDS = ['alert', 'confirm', 'prompt'] as const;

interface Dialog {
  frame: WebFrameMain | null;
  dialogType: string;
  messageText: string;
  defaultPromptText: string;
}

type Answered = (accept: boolean, text: string) => void;

interface OpenAlert {
  said: AlertSaid;
  answered: Answered;
}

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
  // A frame of another site runs apart from its page, so both can wait for an answer at once.
  private waiting: OpenAlert[] = [];
  private leaving = false;
  private refused = 0;
  private held: (() => void) | undefined;

  constructor(
    contents: WebContents,
    private readonly events: Pick<PageEvents, 'alert'>,
  ) {
    // Electron's own box can't be closed or answered from code, and it dismisses every prompt(). This private event is the only way to replace it.
    const electron = contents as unknown as NodeJS.EventEmitter;
    electron.removeAllListeners('-run-dialog');
    electron.on('-run-dialog', (dialog: Dialog, answered: Answered) => this.opened(dialog, answered));
    electron.on('-cancel-dialogs', () => this.dismissAll());
    contents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
      if (!isMainFrame || isSameDocument || !this.open) return;
      void this.leave();
    });
    contents.on('did-navigate', () => (this.leaving = false));
    contents.on('did-fail-load', (_event, _code, _description, _url, isMainFrame) => isMainFrame && (this.leaving = false));
    contents.on('render-process-gone', () => this.dismissAll());
  }

  get open(): boolean {
    return this.waiting.length > 0;
  }

  // A script that opens alerts in a loop never lets the next page load: the promise resolves once it is clear that it won't.
  leave(): Promise<void> {
    this.leaving = true;
    this.refused = 0;
    const held = new Promise<void>((resolve) => (this.held = resolve));
    this.dismissAll();
    return held;
  }

  answer({ accept, text = '' }: AlertAnswer): void {
    const answered = this.waiting.shift();
    if (!answered) return;
    this.events.alert(this.waiting[0]?.said);
    answered.answered(accept, text);
  }

  private opened({ frame, dialogType, messageText, defaultPromptText }: Dialog, answered: Answered): void {
    const kind = KINDS.find((known) => known === dialogType);
    if (!kind || this.leaving) {
      answered(false, '');
      if (kind && ++this.refused === REFUSED_BEFORE_HELD) this.held?.();
      return;
    }
    const site = (frame && siteOfLiveFrame(frame)) ?? '';
    const said = { kind, text: messageText.slice(0, MAX_TEXT), ...(kind === 'prompt' && { preset: defaultPromptText.slice(0, MAX_TEXT) }), site };
    this.waiting.push({ said, answered });
    if (this.waiting.length === 1) this.events.alert(said);
  }

  private dismissAll(): void {
    if (!this.open) return;
    const dismissed = this.waiting;
    this.waiting = [];
    this.events.alert(undefined);
    for (const { answered } of dismissed) answered(false, '');
  }
}
