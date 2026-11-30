// Where Loom keeps things in an Environment, from what its bridge reports.

type Where = { os?: string; home?: string };

const slashedHome = (home: string) => home.replaceAll('\\', '/');

/**
 * The Environment's temp directory: `/tmp`, or on native Windows `%TEMP%`,
 * which the bridge doesn't report, so its usual place under the home.
 */
export function tempDirOf({ os, home }: Where): string {
  if (os === 'windows' && home) return `${slashedHome(home)}/AppData/Local/Temp`;
  return '/tmp';
}

/** Loom's data folder in the Environment, where what Loom installs there goes. */
export function dataDirOf({ os, home }: { os: string; home: string }): string {
  if (os === 'windows') return `${slashedHome(home)}/AppData/Local/loom`;
  if (os === 'darwin') return `${slashedHome(home)}/Library/Application Support/loom`;
  return `${slashedHome(home)}/.local/share/loom`;
}

/**
 * Where the agent's copies of attachments go in the Environment: in the
 * user's cache folder rather than the temp directory, which may be in memory,
 * or in the temp directory when the bridge gives no home.
 */
export function attachmentsDirOf({ os, home }: Where): string {
  if (!home) return `${tempDirOf({ os, home })}/loom-attachments`;
  if (os === 'windows') return `${dataDirOf({ os, home })}/attachments`;
  if (os === 'darwin') return `${slashedHome(home)}/Library/Caches/loom/attachments`;
  return `${slashedHome(home)}/.cache/loom/attachments`;
}
