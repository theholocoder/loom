import { UserError } from '../shared/errors';
import type { UpdateStatus } from '../shared/api';
import type { Clock, TimerHandle } from './clock';
import { Topic } from './topic';

export const UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000;

export interface Updater {
  checkAndDownload(preReleases: boolean): Promise<string | null>;
  quitAndInstall(): Promise<void>;
}

export function updatesItself({ packaged, platform, env }: { packaged: boolean; platform: NodeJS.Platform; env: NodeJS.ProcessEnv }): boolean {
  if (!packaged || env.LOOM_SELF_TEST || env.LOOM_NO_UPDATES) return false;
  // macOS only installs an update signed with a Developer ID, which Loom's builds are not.
  if (platform === 'darwin') return false;
  return platform !== 'linux' || !!env.APPIMAGE;
}

export class Updates {
  readonly status: Topic<UpdateStatus>;
  private checking = false;
  private preReleases = false;
  private timer: TimerHandle | undefined;
  private stopped = false;

  constructor(
    private readonly updater: Updater | undefined,
    private readonly clock: Clock,
  ) {
    this.status = new Topic<UpdateStatus>({ state: updater ? 'none' : 'off' });
  }

  start(): void {
    if (!this.updater || this.stopped) return;
    this.check();
    this.schedule();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== undefined) this.clock.clearTimeout(this.timer);
  }

  setPreReleases(on: boolean): void {
    if (on === this.preReleases) return;
    this.preReleases = on;
    const started = this.timer !== undefined;
    if (on && started) this.check();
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
    if (this.checking || this.stopped || !this.updater) return;
    this.checking = true;
    const { preReleases } = this;
    const ended = () => {
      this.checking = false;
      if (this.preReleases && !preReleases) this.check();
    };
    this.updater.checkAndDownload(preReleases).then(
      (version) => {
        if (version && !this.stopped) this.offer(version);
        ended();
      },
      (error: unknown) => {
        console.warn('Loom could not check for updates:', error instanceof Error ? error.message : error);
        ended();
      },
    );
  }

  private offer(version: string): void {
    const { value } = this.status;
    if (value.state === 'ready' && value.version === version) return;
    this.status.set({ state: 'ready', version });
  }
}
