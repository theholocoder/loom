export interface PageError {
  text: string;
  site?: string;
}

const KEPT = 50;
const MAX_TEXT = 1_000;

export class PageErrors {
  private kept: { error: PageError; times: number }[] = [];
  private missing = false;

  add({ text, site }: PageError): void {
    const error = { text: text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text, site };
    const last = this.kept.at(-1);
    if (last?.error.text === error.text && last.error.site === site) return void last.times++;
    this.kept.push({ error, times: 1 });
    if (this.kept.length <= KEPT) return;
    this.kept.shift();
    this.missing = true;
  }

  lost(): void {
    this.missing = true;
  }

  read(mayRead: (site: string | undefined) => boolean): { lines: string[]; missing: boolean } {
    const read = {
      lines: this.kept.filter(({ error }) => mayRead(error.site)).map(({ error, times }) => (times > 1 ? `${error.text} (${times} times)` : error.text)),
      missing: this.missing,
    };
    this.kept = [];
    this.missing = false;
    return read;
  }
}
