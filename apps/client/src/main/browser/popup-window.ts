import { BaseWindow, WebContentsView, type BrowserWindow, type WebContents, type WebPreferences } from 'electron';
import { siteOf } from '../../shared/browser';

const SIZE = { width: 520, height: 720 };
const STRIP = 36;

export class PopupWindow {
  readonly contents: WebContents;
  private readonly window: BaseWindow;
  private readonly strip: WebContentsView;
  private readonly page: WebContentsView;

  constructor(
    parent: BrowserWindow,
    private readonly opener: string,
    webContents: WebContents | undefined, webPreferences: WebPreferences) {
    this.window = new BaseWindow({ parent, ...SIZE, title: 'Loom', autoHideMenuBar: true });
    this.strip = new WebContentsView({ webPreferences: { sandbox: true, javascript: false, partition: 'loom-browser-strip' } });
    this.page = new WebContentsView(webContents ? { webContents } : { webPreferences });
    this.contents = this.page.webContents;
    this.window.contentView.addChildView(this.page);
    this.window.contentView.addChildView(this.strip);
    this.window.on('resize', () => this.layOut());
    this.window.on('closed', () => {
      for (const { webContents: contents } of [this.page, this.strip]) if (!contents.isDestroyed()) contents.close();
    });
    this.contents.on('did-navigate', (_event, url) => this.says(url));
    this.contents.on('destroyed', () => this.close());
    this.layOut();
    this.says('');
  }

  close(): void {
    if (!this.window.isDestroyed()) this.window.close();
  }

  private says(url: string): void {
    const address = siteOf(url) === undefined ? `Blank page from ${this.opener || 'the page'}` : new URL(url).origin;
    this.window.setTitle(address);
    void this.strip.webContents.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(stripOf(address))}`).catch(() => undefined);
  }

  private layOut(): void {
    const { width, height } = this.window.getContentBounds();
    this.strip.setBounds({ x: 0, y: 0, width, height: STRIP });
    this.page.setBounds({ x: 0, y: STRIP, width, height: Math.max(0, height - STRIP) });
  }
}

const ESCAPED: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;' };

function stripOf(address: string): string {
  const text = address.replace(/[&<>]/g, (character) => ESCAPED[character]!);
  return `<!doctype html><body style="box-sizing:border-box;height:${STRIP}px;margin:0;padding:0 12px;background:#14161f;color:#e8eaf2;border-bottom:2px solid #8f96ff;font:13px/${STRIP - 2}px system-ui;white-space:nowrap;overflow:hidden;direction:rtl;text-align:left;text-overflow:ellipsis"><bdi dir="ltr">${text}</bdi>`;
}
