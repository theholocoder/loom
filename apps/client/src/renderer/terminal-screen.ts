import { FitAddon } from '@xterm/addon-fit';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { WebglAddon } from '@xterm/addon-webgl';
import { Terminal, type ITheme } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';

export interface TerminalScreen {
  readonly element: HTMLElement;
  write(data: Uint8Array, shown: () => void): void;
  onInput(listener: (data: string) => void): void;
  fit(): { cols: number; rows: number } | undefined;
  focus(): void;
  restyle(): void;
  dispose(): void;
}

export interface ScreenOptions {
  openLink(url: string): void;
  isShortcut(event: KeyboardEvent): boolean;
}

export function createTerminalScreen(options: ScreenOptions): TerminalScreen {
  const element = document.createElement('div');
  element.className = 'terminal-screen';
  const terminal = new Terminal({ ...style(), cursorBlink: true, scrollback: 5000, allowProposedApi: true });
  const fitAddon = new FitAddon();
  terminal.loadAddon(fitAddon);
  terminal.loadAddon(new Unicode11Addon());
  terminal.unicode.activeVersion = '11';
  terminal.loadAddon(new WebLinksAddon((_event, url) => options.openLink(url)));
  terminal.attachCustomKeyEventHandler((event) => {
    if (event.type !== 'keydown') return true;
    if (options.isShortcut(event)) return false;
    const ctrlShift = (event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey;
    if (ctrlShift && event.code === 'KeyC') {
      // Kept from the window's own copy and paste (macOS's Edit menu), which would act as well.
      event.preventDefault();
      const selection = terminal.getSelection();
      if (selection) void navigator.clipboard.writeText(selection).catch(() => {});
      return false;
    }
    if (ctrlShift && event.code === 'KeyV') {
      event.preventDefault();
      void navigator.clipboard
        .readText()
        .then((text) => terminal.paste(text))
        .catch(() => {});
      return false;
    }
    return true;
  });
  let opened = false;
  let webgl: WebglAddon | undefined;
  const open = () => {
    if (opened || !element.isConnected) return;
    opened = true;
    terminal.open(element);
    try {
      webgl = new WebglAddon();
      webgl.onContextLoss(() => {
        webgl?.dispose();
        webgl = undefined;
      });
      terminal.loadAddon(webgl);
    } catch {
      webgl = undefined;
    }
  };
  return {
    element,
    write: (data, shown) => terminal.write(data, shown),
    onInput: (listener) => {
      terminal.onData(listener);
      terminal.onBinary(listener);
    },
    fit: () => {
      open();
      if (!element.offsetWidth || !element.offsetHeight) return undefined;
      fitAddon.fit();
      return { cols: terminal.cols, rows: terminal.rows };
    },
    focus: () => terminal.focus(),
    restyle: () => {
      const { theme, fontFamily } = style();
      terminal.options.theme = theme;
      terminal.options.fontFamily = fontFamily;
    },
    dispose: () => {
      webgl?.dispose();
      terminal.dispose();
      element.remove();
    },
  };
}

function style(): { theme: ITheme; fontFamily: string; fontSize: number } {
  const css = getComputedStyle(document.documentElement);
  const token = (name: string) => css.getPropertyValue(name).trim() || undefined;
  return {
    fontFamily: token('--mono') ?? 'monospace',
    fontSize: 13,
    theme: {
      background: token('--code'),
      foreground: token('--text'),
      cursor: token('--accent'),
      cursorAccent: token('--code'),
      selectionBackground: token('--sel'),
      red: token('--err'),
      green: token('--ok'),
      yellow: token('--wait'),
      blue: token('--work'),
      magenta: token('--accent'),
    },
  };
}
