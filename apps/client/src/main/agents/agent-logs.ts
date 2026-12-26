import { randomBytes } from 'node:crypto';
import { createWriteStream, mkdirSync, openSync, type WriteStream } from 'node:fs';
import { readdir, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { Clock } from '../clock';

const KEPT_FOR_MS = 14 * 24 * 60 * 60 * 1000;
const KEPT_FILES = 200;
const MAX_STDERR_BYTES = 5 << 20;

export interface AgentLog {
  readonly path: string;
  stderr(chunk: Buffer): void;
  note(line: string): void;
  end(reason: string): void;
}

export interface AgentLaunch {
  agent: string;
  environment: string;
  command: string;
  args: string[];
  workingCopy: string;
}

function openToAppend(path: string): number | undefined {
  try {
    return openSync(path, 'a');
  } catch {
    return undefined;
  }
}

export class AgentLogs {
  constructor(
    private readonly dir: string,
    private readonly clock: Clock,
  ) {
    try {
      mkdirSync(dir, { recursive: true });
    } catch {}
  }

  open({ agent, environment, command, args, workingCopy }: AgentLaunch): AgentLog | undefined {
    const stamp = new Date(this.clock.now()).toISOString().replaceAll(':', '-');
    const path = join(this.dir, `${stamp}-${agent.toLowerCase().replaceAll(/[^a-z0-9]+/g, '-')}-${randomBytes(3).toString('hex')}.log`);
    const fd = openToAppend(path);
    if (fd === undefined) return undefined;
    let stream: WriteStream | undefined = createWriteStream(path, { fd });
    stream.on('error', () => (stream = undefined));
    let stderrBytes = 0;
    const note = (line: string) => stream?.write(`loom: ${line}\n`);
    note(`${agent} in ${environment}`);
    note(`command ${[command, ...args].join(' ')}`);
    note(`working copy ${workingCopy}`);
    return {
      path,
      stderr: (chunk) => {
        if (stderrBytes >= MAX_STDERR_BYTES) return;
        stderrBytes += chunk.length;
        stream?.write(chunk);
        if (stderrBytes >= MAX_STDERR_BYTES) note(`stderr cut off after ${MAX_STDERR_BYTES} bytes`);
      },
      note,
      end: (reason) => {
        note(reason);
        stream?.end();
        stream = undefined;
      },
    };
  }

  async prune(): Promise<void> {
    const names = (await readdir(this.dir).catch(() => [])).filter((name) => name.endsWith('.log')).sort();
    const oldest = this.clock.now() - KEPT_FOR_MS;
    const removeIfOld = async (name: string, index: number) => {
      const path = join(this.dir, name);
      if (index < names.length - KEPT_FILES || (await stat(path)).mtimeMs < oldest) await unlink(path);
    };
    await Promise.all(names.map((name, index) => removeIfOld(name, index).catch(() => {})));
  }
}
