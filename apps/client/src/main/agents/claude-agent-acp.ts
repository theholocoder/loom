// The ACP wrapper Claude Code needs, `claude-agent-acp`, which Loom provides
// (ADR 0014): each Loom release pins one version and the SHA-256 of its
// binary for each platform. Main downloads the release archive for an
// Environment's platform once, keeps only the wrapper, checks it and caches
// it on this machine, then sends it into each Environment through its bridge.
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream } from 'node:stream/web';
import type { AgentInstall, BridgeInfo } from '../../shared/api';
import type { BridgeCall } from '../environments/exec';
import { BEGIN_TIMEOUT_MS, isUploaded, uploadFile } from '../environments/upload';
import type { DetectContext } from './registry';
import { extractFile } from './archive';

export type WrapperPlatform = 'linux-x64' | 'windows-x64';

/** The wrapper's binary for one platform, and the release archive it comes in. */
export interface WrapperBinary {
  archive: string;
  /** Its file name, in the archive and once installed. */
  name: string;
  size: number;
  sha256: string;
}

export interface WrapperRelease {
  version: string;
  binaries: Record<WrapperPlatform, WrapperBinary>;
}

/** The release this Loom drives Claude Code with, tested against Claude Code 2.1.332. */
export const CLAUDE_AGENT_ACP: WrapperRelease = {
  version: '0.113.0',
  binaries: {
    'linux-x64': { archive: 'claude-agent-acp-linux-x64.tar.gz', name: 'claude-agent-acp', size: 112_679_088, sha256: '08c37743b14eb0b1c0624be581fa50e5c88771ebce990576498baafd756f9379' },
    'windows-x64': { archive: 'claude-agent-acp-windows-x64.zip', name: 'claude-agent-acp.exe', size: 118_842_368, sha256: '12f48b17a7ad5f7bb0a252bbdb0807f9a29b1852e7320f7f88712825a6da92b2' },
  },
};

/** Where release archives come from. */
export interface ReleaseSource {
  /** The archive `archive` of the release `version`, and its size when known. */
  open(version: string, archive: string): Promise<{ body: Readable; size?: number }>;
}

/** The wrapper's GitHub releases. */
export const GITHUB_RELEASES: ReleaseSource = {
  async open(version, archive) {
    const url = `https://github.com/agentclientprotocol/claude-agent-acp/releases/download/v${version}/${archive}`;
    const response = await fetch(url);
    if (!response.ok || !response.body) throw new Error(`${url} answered ${response.status} ${response.statusText}`.trim());
    const length = Number(response.headers.get('content-length'));
    return { body: Readable.fromWeb(response.body as ReadableStream<Uint8Array>), ...(length > 0 && { size: length }) };
  },
};

/** The folder in `userData` the checked binaries are cached in, by version and platform. */
export const WRAPPER_CACHE_FOLDER = 'claude-agent-acp';

/** Loom's data folder in an Environment, where installed wrappers go. */
function dataDirOf({ os, home }: BridgeInfo): string {
  const slashed = home.replaceAll('\\', '/');
  if (os === 'windows') return `${slashed}/AppData/Local/loom`;
  return `${slashed}/.local/share/loom`;
}

function platformOf({ os, arch }: BridgeInfo): WrapperPlatform | undefined {
  if (arch !== 'amd64') return undefined;
  if (os === 'linux') return 'linux-x64';
  if (os === 'windows') return 'windows-x64';
  return undefined;
}

/** Downloads, caches and installs one pinned release of the wrapper. */
export class WrapperInstaller {
  /** The downloads going, by platform: Environments of one platform share one. */
  private downloads = new Map<WrapperPlatform, Promise<string>>();
  /** Who hears each download's progress. */
  private listeners = new Map<WrapperPlatform, Set<(install: AgentInstall) => void>>();

  constructor(private readonly options: { release: WrapperRelease; source: ReleaseSource; userDataDir: string }) {}

  get version(): string {
    return this.options.release.version;
  }

  /** Where the wrapper goes in the Environment the bridge runs in. */
  path(bridge: BridgeInfo): string {
    const { binary } = this.binaryFor(bridge);
    return `${this.folder(bridge)}/${this.version}/${binary.name}`;
  }

  /**
   * Installs the wrapper in the Environment, unless it is there already,
   * downloading it first unless this machine has it; then removes the other
   * versions there. `onProgress` hears each step. Resolves to its path.
   */
  async install(call: BridgeCall, { bridge, local }: Pick<DetectContext, 'bridge' | 'local'>, onProgress: (install: AgentInstall) => void): Promise<string> {
    const { platform, binary } = this.binaryFor(bridge);
    const path = this.path(bridge);
    const file = { name: binary.name, size: binary.size, sha256: binary.sha256, executable: true };
    if (!(await isUploaded(call, path, file))) {
      const cached = await this.cached(platform, binary, onProgress);
      if (local) {
        onProgress({ step: 'copying' });
        await call('files.copyTo', BEGIN_TIMEOUT_MS, { from: cached, to: path, size: file.size, sha256: file.sha256, executable: true });
      } else {
        onProgress({ step: 'copying', progress: 0 });
        await uploadFile(call, cached, path, file, { onSent: (sent) => onProgress({ step: 'copying', progress: Math.floor((100 * sent) / binary.size) / 100 }) });
      }
    }
    const { names } = await call<{ names: string[] }>('files.list', LIST_TIMEOUT_MS, { path: this.folder(bridge) });
    for (const name of names.filter((n) => n !== this.version)) await call('files.remove', REMOVE_TIMEOUT_MS, { path: `${this.folder(bridge)}/${name}` });
    return path;
  }

  private folder(bridge: BridgeInfo): string {
    return `${dataDirOf(bridge)}/claude-agent-acp`;
  }

  private binaryFor(bridge: BridgeInfo): { platform: WrapperPlatform; binary: WrapperBinary } {
    const platform = platformOf(bridge);
    if (!platform) throw new Error(`Loom has no Claude Code wrapper for ${bridge.os} on ${bridge.arch}.`);
    return { platform, binary: this.options.release.binaries[platform] };
  }

  /** The checked binary for `platform` on this machine, downloaded unless it is there. */
  private cached(platform: WrapperPlatform, binary: WrapperBinary, onProgress: (install: AgentInstall) => void): Promise<string> {
    let download = this.downloads.get(platform);
    const listeners = (this.listeners.get(platform) ?? new Set()).add(onProgress);
    this.listeners.set(platform, listeners);
    if (!download) {
      download = this.download(platform, binary, (install) => {
        for (const listener of this.listeners.get(platform) ?? []) listener(install);
      }).finally(() => {
        this.downloads.delete(platform);
        this.listeners.delete(platform);
      });
      this.downloads.set(platform, download);
    }
    return download;
  }

  private async download(platform: WrapperPlatform, binary: WrapperBinary, onProgress: (install: AgentInstall) => void): Promise<string> {
    const { release, source, userDataDir } = this.options;
    const cache = join(userDataDir, WRAPPER_CACHE_FOLDER);
    const folder = join(cache, release.version, platform);
    const cached = join(folder, binary.name);
    if ((await sha256Of(cached)) === binary.sha256) return cached;
    await mkdir(folder, { recursive: true });
    const archive = join(folder, binary.archive);
    const extracted = `${cached}.part`;
    try {
      onProgress({ step: 'downloading' });
      const { body, size } = await source.open(release.version, binary.archive);
      let received = 0;
      let percent = 0;
      const count = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          received += chunk.length;
          const now = size ? Math.floor((100 * received) / size) : 0;
          if (now > percent) onProgress({ step: 'downloading', progress: (percent = now) / 100 });
          callback(null, chunk);
        },
      });
      await pipeline(body, count, createWriteStream(archive));
      const { sha256 } = await extractFile(archive, binary.name, extracted);
      if (sha256 !== binary.sha256) {
        throw new Error(`The Claude Code wrapper downloaded isn't the one Loom pins: its SHA-256 is ${sha256}, not ${binary.sha256}.`);
      }
      await rename(extracted, cached);
    } finally {
      await rm(archive, { force: true });
      await rm(extracted, { force: true });
    }
    for (const version of await readdir(cache)) if (version !== release.version) await rm(join(cache, version), { recursive: true, force: true });
    return cached;
  }
}

/** The SHA-256 of the file at `path`, or undefined when there is none. */
async function sha256Of(path: string): Promise<string | undefined> {
  const hash = createHash('sha256');
  try {
    await pipeline(createReadStream(path), hash);
  } catch {
    return undefined;
  }
  return hash.digest('hex');
}

/** How long the bridge gets to list the installed versions, and to remove one. */
const LIST_TIMEOUT_MS = 30_000;
const REMOVE_TIMEOUT_MS = 60_000;
