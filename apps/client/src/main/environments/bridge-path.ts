import { join } from 'node:path';

export function bridgeBinaryPath(dir: string, platform = process.platform, arch = process.arch): string {
  return join(dir, `loom-bridge-${platform}-${arch}${platform === 'win32' ? '.exe' : ''}`);
}
