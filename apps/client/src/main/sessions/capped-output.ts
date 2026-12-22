import { stripVTControlCharacters } from 'node:util';
import { StringDecoder } from 'node:string_decoder';

const KEPT_AT_EACH_END = 15_000;

export class CappedOutput {
  private start = '';
  private end = '';
  private length = 0;

  stream(): (chunk: Buffer) => void {
    const decoder = new StringDecoder('utf8');
    return (chunk) => this.add(decoder.write(chunk));
  }

  get text(): string {
    const cut = this.length - this.start.length - this.end.length;
    const between = cut > 0 ? `\n… ${cut.toLocaleString('en')} characters cut …\n` : '';
    return stripVTControlCharacters(`${this.start}${between}${this.end}`);
  }

  private add(text: string): void {
    this.length += text.length;
    const room = KEPT_AT_EACH_END - this.start.length;
    this.start += text.slice(0, room);
    this.end = (this.end + text.slice(room)).slice(-KEPT_AT_EACH_END);
  }
}
