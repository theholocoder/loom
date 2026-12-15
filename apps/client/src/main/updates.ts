import { UserError } from '../shared/errors';
import type { UpdateStatus } from '../shared/api';
import type { Clock, TimerHandle } from './clock';
import { Topic } from './topic';

export const UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000;

export interface Updater {
  checkAndDownload(): Promise<string | null>;
  quitAndInstall(): Promise<void>;
}

export class Updates {
  readonly status = new Topic<UpdateStatus>({ state: 'none' });
  private checking = false;
  private timer: TimerHandle | undefined;
  private stopped = false;

  constructor(
    private readonly updater: Updater | undefined,
    private readonly clock: Clock,
  ) {}

  start(): void {
    if (!this.updater || this.stopped) return;
    this.check();
    this.schedule();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== undefined) this.clock.clearTimeout(this.timer);
  }

  async restart(): Promise<void> {
    if (!this.updater || this.status.value.state !== 'ready') throw new UserError('There is no update downloaded to install.');
    await this.updater.quitAndInstall();
  }

  private schedule(): void {
    this.timer = this.clock.setTimeout(() => {
      if (this.stopped) return;
      this.check();
      this.schedule();
    }, UPDATE_CHECK_INTERVAL_MS);
  }

  private check(): void {
    if (this.checking || !this.updater) return;
    this.checking = true;
    this.updater.checkAndDownload().then(
      (version) => {
        this.checking = false;
        if (version && !this.stopped) this.offer(version);
      },
      (error: unknown) => {
        this.checking = false;
        console.warn('Loom could not check for updates:', error instanceof Error ? error.message : error);
      },
    );
  }

  private offer(version: string): void {
    const { value } = this.status;
    if (value.state === 'ready' && value.version === version) return;
    this.status.set({ state: 'ready', version });
  }
}
