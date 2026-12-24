import type { RestartOptions, Updater } from '../../src/main/updates';

export class StandInUpdater implements Updater {
  checks: Array<(version: string | null) => void> = [];
  preReleases: boolean[] = [];
  installs: RestartOptions[] = [];

  checkAndDownload(preReleases: boolean): Promise<string | null> {
    this.preReleases.push(preReleases);
    return new Promise((resolve, reject) => this.checks.push((version) => (version === 'fail' ? reject(new Error('offline')) : resolve(version))));
  }

  quitAndInstall(options: RestartOptions): Promise<void> {
    this.installs.push(options);
    return Promise.resolve();
  }

  answer(version: string | null): void {
    const check = this.checks.shift();
    if (!check) throw new Error('no check is going');
    check(version);
  }
}
