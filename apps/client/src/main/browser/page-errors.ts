export interface PageError {
  text: string;
  site?: string;
  byLoom?: true;
}

const KEPT = 50;
const MAX_TEXT = 1_000;

export class PageErrors {
  private kept: { error: PageError; times: number }[] = [];
  private missing = false;

  add({ text, site, byLoom }: PageError): void {
    const error = { text: text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text, site, byLoom };
    const last = this.kept.at(-1);
    if (last?.error.text === error.text && last.error.site === site && last.error.byLoom === byLoom) return void last.times++;
    this.kept.push({ error, times: 1 });
    if (this.kept.length <= KEPT) return;
    this.kept.shift();
    this.missing = true;
  }

  lost(): void {
    this.missing = true;
  }

  read(mayRead: (site: string | undefined) => boolean): { lines: string[]; byLoom: string[]; missing: boolean } {
    const said = (byLoom: boolean) => this.kept.filter(({ error }) => !!error.byLoom === byLoom && mayRead(error.site)).map(({ error, times }) => (times > 1 ? `${error.text} (${times} times)` : error.text));
    const read = {
      lines: said(false),
      byLoom: said(true),
      missing: this.missing,
    };
    this.kept = [];
    this.missing = false;
    return read;
  }
}
