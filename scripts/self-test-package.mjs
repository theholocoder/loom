//   node scripts/self-test-package.mjs <Loom-….AppImage | Loom-Setup-….exe | Loom-….dmg>
//
// The Windows installer is installed first, silently and for this user only,
// and the installed Loom is launched. The macOS app is copied out of its dmg,
// its signature is verified, and the copy is launched. The environment is
// passed on, so LOOM_SQLITE_DRIVER=node:sqlite tests the fallback driver.
import { execFileSync, spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const TIMEOUT_MS = 120_000;

const artifact = process.argv[2];
if (!artifact || !existsSync(artifact)) {
  console.error('usage: node scripts/self-test-package.mjs <AppImage | NSIS installer | dmg>');
  process.exit(2);
}

const workDir = mkdtempSync(join(tmpdir(), 'loom-self-test-'));

function copyFromDmg() {
  const volume = join(workDir, 'volume');
  const app = join(workDir, 'Loom.app');
  mkdirSync(volume);
  execFileSync('hdiutil', ['attach', resolve(artifact), '-nobrowse', '-readonly', '-mountpoint', volume], { stdio: 'inherit' });
  try {
    execFileSync('ditto', [join(volume, 'Loom.app'), app], { stdio: 'inherit' });
  } finally {
    execFileSync('hdiutil', ['detach', volume, '-force'], { stdio: 'inherit' });
  }
  return app;
}

function launchLine() {
  if (artifact.endsWith('.AppImage')) {
    // GitHub's runners have no FUSE to mount it, nor a display, nor Chromium's sandbox.
    return { command: resolve(artifact), args: ['--appimage-extract-and-run', '--no-sandbox', '--ozone-platform=headless'] };
  }
  if (artifact.endsWith('.exe')) {
    execFileSync(resolve(artifact), ['/S'], { stdio: 'inherit' });
    const programs = join(process.env.LOCALAPPDATA ?? '', 'Programs');
    const installed = readdirSync(programs)
      .map((dir) => join(programs, dir, 'Loom.exe'))
      .find((exe) => existsSync(exe));
    if (!installed) throw new Error(`Loom.exe is not under ${programs} after installing ${artifact}`);
    console.log(`installed ${installed}`);
    return { command: installed, args: [] };
  }
  if (artifact.endsWith('.dmg')) {
    const app = copyFromDmg();
    execFileSync('codesign', ['--verify', '--deep', '--strict', '--verbose=2', app], { stdio: 'inherit' });
    // --deep only looks for code where macOS expects it, which Resources isn't.
    const bridge = join(app, 'Contents/Resources/bridge', `loom-bridge-darwin-${process.arch}`);
    execFileSync('codesign', ['--verify', '--strict', '--verbose=2', bridge], { stdio: 'inherit' });
    return { command: join(app, 'Contents/MacOS/Loom'), args: [] };
  }
  throw new Error(`${artifact} is not an AppImage, an NSIS installer or a dmg`);
}

const { command, args } = launchLine();
const userDataDir = join(workDir, 'user-data');
mkdirSync(userDataDir);
// Into a file, not a pipe: from an AppImage, what Loom prints to a pipe can be lost.
const logFile = join(userDataDir, 'self-test.log');
const log = openSync(logFile, 'w');
const child = spawn(command, args, { env: { ...process.env, LOOM_SELF_TEST: '1', LOOM_USER_DATA_DIR: userDataDir }, stdio: ['ignore', log, log] });
const timer = setTimeout(() => {
  console.error(`Loom did not quit within ${TIMEOUT_MS / 1000} s`);
  child.kill();
}, TIMEOUT_MS);
child.on('exit', (code, signal) => {
  clearTimeout(timer);
  closeSync(log);
  // Not the file list --appimage-extract-and-run prints as it extracts, which
  // isn't always cut into lines: a path, or the end of one, with no spaces.
  const output = readFileSync(logFile, 'utf8');
  for (const line of output.split(/[\r\n]+/)) {
    const said = line.replace(/\S*appimage_extracted_[0-9a-f]*(\/\S*)?/g, '').trim();
    if (said && !/^\S*\/\S*$/.test(said)) console.log(said);
  }
  rmSync(workDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  console.log(`Loom exited with ${signal ?? code}`);
  // Every Mac Loom runs on can load better-sqlite3: falling back means its binary is missing or badly signed.
  if (artifact.endsWith('.dmg') && !process.env.LOOM_SQLITE_DRIVER && output.includes('better-sqlite3 could not load')) {
    console.error('better-sqlite3 did not load');
    process.exit(1);
  }
  process.exit(code ?? 1);
});
