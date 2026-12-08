export class KeptAnswers<T> {
  private readonly kept = new Map<string, Promise<T>>();
  private readonly asking = new Map<string, Promise<T>>();

  constructor(private readonly worthKeeping: (answer: T) => boolean = () => true) {}

  get(key: string, ask: () => Promise<T>, fresh: boolean): Promise<T> {
    const kept = this.kept.get(key);
    if (kept && !fresh) return kept;
    const asked = this.asking.get(key) ?? this.start(key, ask());
    return kept ? asked.catch(() => kept) : asked;
  }

  clear(): void {
    this.kept.clear();
    this.asking.clear();
  }

  private start(key: string, asked: Promise<T>): Promise<T> {
    this.asking.set(key, asked);
    const settled = (keep: boolean) => {
      if (this.asking.get(key) !== asked) return;
      this.asking.delete(key);
      if (keep) this.kept.set(key, asked);
    };
    asked.then(
      (answer) => settled(this.worthKeeping(answer)),
      () => settled(false),
    );
    return asked;
  }
}
