import { UserError } from '../shared/errors';
import type { UpdateStatus } from '../shared/api';
import type { CannotUpdate } from '../shared/machines';
import type { Clock, TimerHandle } from './clock';
import { Topic } from './topic';

export const UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000;

export interface RestartOptions {
  agreed: boolean;
}

export interface Updater {
  checkAndDownload(preReleases: boolean): Promise<string | null>;
  quitAndInstall(options: RestartOptions): Promise<void>;
}

interface Build {
  packaged: boolean;
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
}

export function whyNoUpdates({ packaged, platform }: Build): CannotUpdate {
  if (!packaged) return 'development';
  return platform === 'darwin' ? 'macos' : 'package';
}

export function updatesItself({ packaged, platform, env }: Build): boolean {
  if (!packaged || env.LOOM_SELF_TEST || env.LOOM_NO_UPDATES) return false;
  // macOS only installs an update signed with a Developer ID, which Loom's builds are not.
  if (platform === 'darwin') return false;
  return platform !== 'linux' || !!env.APPIMAGE;
}

export class Updates {
  readonly status: Topic<UpdateStatus>;
  private checking: Promise<void> | undefined;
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
    void this.check();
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
    if (on && started) void this.check();
  }

  async look(): Promise<boolean> {
    await this.checking;
    if (this.status.value.state === 'none') await this.check();
    return this.status.value.state === 'ready';
  }

  async restart(options: RestartOptions = { agreed: false }): Promise<void> {
    if (!this.updater || this.status.value.state !== 'ready') throw new UserError('There is no update downloaded to install.');
    await this.updater.quitAndInstall(options);
  }

  private schedule(): void {
    this.timer = this.clock.setTimeout(() => {
      if (this.stopped) return;
      void this.check();
      this.schedule();
    }, UPDATE_CHECK_INTERVAL_MS);
  }

  private check(): Promise<void> {
    if (this.checking || this.stopped || !this.updater) return this.checking ?? Promise.resolve();
    const { preReleases } = this;
    const ended = () => {
      this.checking = undefined;
      if (this.preReleases && !preReleases) void this.check();
    };
    this.checking = this.updater.checkAndDownload(preReleases).then(
      (version) => {
        if (version && !this.stopped) this.offer(version);
        ended();
      },
      (error: unknown) => {
        console.warn('Loom could not check for updates:', error instanceof Error ? error.message : error);
        ended();
      },
    );
    return this.checking;
  }

  private offer(version: string): void {
    const { value } = this.status;
    if (value.state === 'ready' && value.version === version) return;
    this.status.set({ state: 'ready', version });
  }
}
