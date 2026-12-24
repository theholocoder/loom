import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Sqlite } from './sqlite';

export const SNAPSHOTS_DIR = 'snapshots';
const RESTORES_FILE = 'snapshot-restores';
const KEEP = 3;
const SNAPSHOT_NAME = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-v\d+\.db$/;

export function snapshotsDir(userDataDir: string): string {
  return join(userDataDir, SNAPSHOTS_DIR);
}

export function listSnapshots(userDataDir: string): string[] {
  const dir = snapshotsDir(userDataDir);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => SNAPSHOT_NAME.test(name))
    .sort()
    .map((name) => join(dir, name));
}

export function takeSnapshot(sqlite: Sqlite, userDataDir: string, version: number, now: number): void {
  const dir = snapshotsDir(userDataDir);
  mkdirSync(dir, { recursive: true });
  sqlite.run('VACUUM INTO ?', unused(now, (t) => join(dir, `${stamp(t)}-v${version}.db`)));
  for (const old of listSnapshots(userDataDir).slice(0, -KEEP)) rmSync(old, { force: true });
}

export function restoreLatestSnapshot(databasePath: string, userDataDir: string, now: number): void {
  const latest = listSnapshots(userDataDir).at(-1);
  if (!latest) throw new Error('there is no snapshot to restore');
  countRestore(userDataDir);
  // Never over an earlier damaged file: renaming onto it would delete it.
  const aside = unused(now, (t) => `${databasePath}.damaged-${stamp(t)}`, ['', '-wal', '-shm']);
  for (const suffix of ['', '-wal', '-shm']) {
    if (existsSync(databasePath + suffix)) renameSync(databasePath + suffix, aside + suffix);
  }
  copyFileSync(latest, databasePath);
}

export function restoresSoFar(userDataDir: string): number {
  const path = join(userDataDir, RESTORES_FILE);
  return existsSync(path) ? Number.parseInt(readFileSync(path, 'utf8'), 10) || 0 : 0;
}

function countRestore(userDataDir: string): void {
  const path = join(userDataDir, RESTORES_FILE);
  writeFileSync(`${path}.new`, String(restoresSoFar(userDataDir) + 1), { flush: true });
  renameSync(`${path}.new`, path);
}

function unused(now: number, at: (time: number) => string, suffixes = ['']): string {
  let time = now;
  while (suffixes.some((suffix) => existsSync(at(time) + suffix))) time++;
  return at(time);
}

function stamp(now: number): string {
  return new Date(now).toISOString().replace(/[:.]/g, '-');
}
