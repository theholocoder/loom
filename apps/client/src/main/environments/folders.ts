type Where = { os?: string; home?: string };

const slashedHome = (home: string) => home.replaceAll('\\', '/');

export function tempDirOf({ os, home }: Where): string {
  if (os === 'windows' && home) return `${slashedHome(home)}/AppData/Local/Temp`;
  return '/tmp';
}

export function dataDirOf({ os, home }: { os: string; home: string }): string {
  if (os === 'windows') return `${slashedHome(home)}/AppData/Local/loom`;
  if (os === 'darwin') return `${slashedHome(home)}/Library/Application Support/loom`;
  return `${slashedHome(home)}/.local/share/loom`;
}

export function attachmentsDirOf({ os, home }: Where): string {
  if (!home) return `${tempDirOf({ os, home })}/loom-attachments`;
  if (os === 'windows') return `${dataDirOf({ os, home })}/attachments`;
  if (os === 'darwin') return `${slashedHome(home)}/Library/Caches/loom/attachments`;
  return `${slashedHome(home)}/.cache/loom/attachments`;
}

export function expandHome(path: string, home: string): string {
  return path.startsWith('~') ? `${home.replace(/[/\\]+$/, '')}${path.slice(1).replaceAll('\\', '/')}` : path;
}
