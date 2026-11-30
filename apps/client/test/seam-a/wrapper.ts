// A stand-in for the Claude Code wrapper's releases: the release source main
// downloads from serves archives built here, laid out as the real ones are (the
// wrapper and a bundled `claude` beside it), with no network.
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { crc32, deflateRawSync, gzipSync } from 'node:zlib';
import type { ReleaseSource, WrapperBinary, WrapperPlatform, WrapperRelease } from '../../src/main/agents/claude-agent-acp';

export interface StandInWrapper {
  release: WrapperRelease;
  source: ReleaseSource;
  /** The wrapper binary each archive holds, as the release pins it. */
  binary(platform: WrapperPlatform): Buffer;
  /** The archives downloaded, in order. */
  downloads: string[];
  /** The archives hold a wrapper other than the one pinned, until set back. */
  tampered: boolean;
  /** Downloads fail, as with no network, until set back. */
  offline: boolean;
}

/** The wrapper of `version`, served by a source that counts its downloads. */
export function standInWrapper(version = '0.113.0'): StandInWrapper {
  const content = (platform: WrapperPlatform, tampered = false) =>
    Buffer.from(`#!/bin/sh\necho claude-agent-acp ${version} ${platform}${tampered ? ' tampered' : ''}\n`);
  const pinned = (platform: WrapperPlatform, archive: string, name: string): WrapperBinary => {
    const data = content(platform);
    return { archive, name, size: data.length, sha256: createHash('sha256').update(data).digest('hex') };
  };
  const binaries: Record<WrapperPlatform, WrapperBinary> = {
    'linux-x64': pinned('linux-x64', 'claude-agent-acp-linux-x64.tar.gz', 'claude-agent-acp'),
    'windows-x64': pinned('windows-x64', 'claude-agent-acp-windows-x64.zip', 'claude-agent-acp.exe'),
  };
  const wrapper: StandInWrapper = {
    release: { version, binaries },
    binary: (platform) => content(platform),
    downloads: [],
    tampered: false,
    offline: false,
    source: {
      async open(asked, archive) {
        if (wrapper.offline) throw new Error('getaddrinfo ENOTFOUND github.com');
        const platform = (Object.keys(binaries) as WrapperPlatform[]).find((p) => binaries[p].archive === archive);
        if (asked !== version || !platform) throw new Error(`404 Not Found: ${asked}/${archive}`);
        wrapper.downloads.push(archive);
        const files = [
          { name: binaries[platform].name, data: content(platform, wrapper.tampered) },
          { name: platform === 'windows-x64' ? 'claude.exe' : 'claude', data: Buffer.from('the bundled Claude Code CLI\n') },
        ];
        const body = archive.endsWith('.zip') ? zip(files) : tarGz(files);
        return { body: Readable.from([body]), size: body.length };
      },
    },
  };
  return wrapper;
}

type ArchivedFile = { name: string; data: Buffer };

function tarGz(files: ArchivedFile[]): Buffer {
  const blocks = files.flatMap(({ name, data }) => {
    const header = Buffer.alloc(512);
    header.write(name, 0);
    header.write('0000755\0', 100);
    header.write('0001750\0', 108);
    header.write('0001750\0', 116);
    header.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124);
    header.write(`${Math.floor(Date.now() / 1000).toString(8).padStart(11, '0')}\0`, 136);
    header.write('        ', 148);
    header.write('0', 156);
    header.write('ustar\0' + '00', 257);
    const sum = header.reduce((total, byte) => total + byte, 0);
    header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
    return [header, data, Buffer.alloc((512 - (data.length % 512)) % 512)];
  });
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
}

function zip(files: ArchivedFile[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const { name, data } of files) {
    const compressed = deflateRawSync(data);
    const fileName = Buffer.from(name);
    const fields = (header: Buffer, at: number) => {
      header.writeUInt16LE(20, at);
      header.writeUInt16LE(0, at + 2);
      header.writeUInt16LE(8, at + 4);
      header.writeUInt32LE(0, at + 6);
      header.writeUInt32LE(crc32(data), at + 10);
      header.writeUInt32LE(compressed.length, at + 14);
      header.writeUInt32LE(data.length, at + 18);
      header.writeUInt16LE(fileName.length, at + 22);
    };
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    fields(local, 4);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    fields(central, 6);
    central.writeUInt32LE(offset, 42);
    locals.push(local, fileName, compressed);
    centrals.push(central, fileName);
    offset += local.length + fileName.length + compressed.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}
