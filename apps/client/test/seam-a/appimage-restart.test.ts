import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import electronBinary from 'electron';
import { beforeEach, describe, expect, it } from 'vitest';
import { restartAppImage } from '../../src/main/appimage-restart';
import { tempDir, until } from './harness';

function waitingForLoomToExit(appImage: string): boolean {
  return readdirSync('/proc').some((pid) => {
    try {
      if (readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0')[0] !== 'sleep') return false;
      const parent = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1]!.split(' ')[1];
      return readFileSync(`/proc/${parent}/cmdline`, 'utf8').split('\0').includes(appImage);
    } catch {
      return false;
    }
  });
}

describe.skipIf(process.platform !== 'linux')('restarting into the updated AppImage', () => {
  let dir: string;
  let appImage: string;
  let record: string;

  beforeEach(() => {
    dir = tempDir('loom-restart-');
    appImage = join(dir, 'Loom 0.1.1.AppImage');
    record = join(dir, 'started');
    writeFileSync(appImage, `#!/bin/sh\n{ printf '%s\\n' "$@"; echo "--env"; env | grep -E '^(APPDIR|APPIMAGE|ARGV0|OWD|APPIMAGE_[A-Z_]*|LOOM_KEPT)=' | sort; echo "--end"; } > '${record}'\n`);
    chmodSync(appImage, 0o755);
  });

  const standInStarted = () => existsSync(record) && readFileSync(record, 'utf8').includes('--end');

  it('starts it once this Loom has exited, with its arguments', async () => {
    const loomUntilKilled = spawn('sleep', ['60']);
    const exited = new Promise((resolve) => loomUntilKilled.once('exit', resolve));
    restartAppImage({ pid: loomUntilKilled.pid!, appImage, args: ['--flag', 'with space'], env: { PATH: process.env.PATH } });

    await until(() => waitingForLoomToExit(appImage));
    expect(existsSync(record)).toBe(false);

    loomUntilKilled.kill();
    await exited;
    await until(standInStarted);
    expect(readFileSync(record, 'utf8').split('\n').slice(0, 2)).toEqual(['--flag', 'with space']);
  });

  it("leaves out the old AppImage's own variables, for the new one's runtime to set", async () => {
    const env = { PATH: process.env.PATH, LOOM_KEPT: '1', APPDIR: '/tmp/.mount_Loom-old', APPIMAGE: '/apps/Loom-0.1.0.AppImage', ARGV0: 'Loom', OWD: '/home', APPIMAGE_SILENT_INSTALL: 'true' };
    const loom = spawn('true');
    await new Promise((resolve) => loom.once('exit', resolve));
    restartAppImage({ pid: loom.pid!, appImage, args: [], env });

    await until(standInStarted);
    expect(readFileSync(record, 'utf8').split('--env\n')[1]?.replace('--end\n', '').trim()).toBe('LOOM_KEPT=1');
  });

  it('passes on none of the descriptors Electron has open', async () => {
    const fds = join(dir, 'fds');
    writeFileSync(appImage, `#!/bin/sh\nfor fd in /proc/$$/fd/*; do readlink "$fd"; done > '${fds}.part'; mv '${fds}.part' '${fds}'\n`);
    const loomDir = join(dir, 'loom');
    mkdirSync(loomDir);
    writeFileSync(join(loomDir, 'package.json'), JSON.stringify({ name: 'loom-stand-in', main: 'main.mjs', type: 'module' }));
    const module = join(import.meta.dirname, '../../src/main/appimage-restart.ts');
    writeFileSync(
      join(loomDir, 'main.mjs'),
      `import { app } from 'electron';\nimport { restartAppImage } from ${JSON.stringify(module)};\napp.whenReady().then(() => { restartAppImage({ pid: process.pid, appImage: ${JSON.stringify(appImage)}, args: [], env: process.env }); app.quit(); });\n`,
    );
    const loom = spawn(electronBinary as unknown as string, ['--no-sandbox', '--ozone-platform=headless', loomDir], { stdio: 'ignore' });
    await new Promise((resolve) => loom.once('exit', resolve));

    await until(() => existsSync(fds), 15_000);
    const stdioAndTheStandInsOwnFiles = new Set(['/dev/null', appImage, `${fds}.part`]);
    expect(new Set(readFileSync(fds, 'utf8').trim().split('\n'))).toEqual(stdioAndTheStandInsOwnFiles);
  }, 30_000);
});
