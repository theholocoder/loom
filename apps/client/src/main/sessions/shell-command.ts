import type { AgentEnvironment } from '../agents/adapter';
import type { Clock } from '../clock';
import type { Channel, ChannelExit } from '../environments/channel';

export type ShellEnvironment = Pick<AgentEnvironment, 'openChannel' | 'bridge'> & { ready(): Promise<void> };

export type ShellStopper = 'user' | 'loom';

export type ShellEnd = { kind: 'exited'; exitCode: number } | { kind: 'not-started'; error: string } | { kind: 'cut-short'; error: string } | { kind: 'stopped'; by: ShellStopper } | { kind: 'timed-out' };

export interface ShellCommand {
  script: string;
  cwd: string;
  env?: Record<string, string>;
  timeoutMs: number;
  onStdout: (chunk: Buffer) => void;
  onStderr: (chunk: Buffer) => void;
}

export interface RunningShell {
  ended: Promise<ShellEnd>;
  stop(by: ShellStopper): Promise<void>;
}

export function runShell(environment: ShellEnvironment, { script, cwd, env, timeoutMs, onStdout, onStderr }: ShellCommand, clock: Clock): RunningShell {
  let channel: Channel | undefined;
  let interruption: Extract<ShellEnd, { kind: 'stopped' | 'timed-out' }> | undefined;
  let interrupted = () => {};
  const interruptedEarly = new Promise<void>((resolve) => (interrupted = resolve));
  const ended = (async (): Promise<ShellEnd> => {
    try {
      await Promise.race([environment.ready(), interruptedEarly]);
      if (interruption) return interruption;
      channel = await environment.openChannel({ ...shellRunning(script, environment.bridge?.()?.os), cwd, ...(env && { env }) });
    } catch (error) {
      return interruption ?? { kind: 'not-started', error: (error as Error).message };
    }
    const timer = clock.setTimeout(() => {
      interruption ??= { kind: 'timed-out' };
      void channel!.kill().catch(() => {});
    }, timeoutMs);
    const exit = await new Promise<ChannelExit>((resolve) => {
      channel!.listen({ onData: onStdout, onStderr, onExit: resolve });
      if (interruption) void channel!.kill().catch(() => {});
      void channel!.closeStdin().catch(() => {});
    });
    clock.clearTimeout(timer);
    if (interruption) return interruption;
    if (exit.error !== undefined || exit.exitCode === undefined) return { kind: 'cut-short', error: exit.error ?? 'it ended without an exit code' };
    return { kind: 'exited', exitCode: exit.exitCode };
  })();
  return {
    ended,
    async stop(by) {
      interruption ??= { kind: 'stopped', by };
      interrupted();
      await channel?.kill().catch(() => {});
      await ended;
    },
  };
}

function shellRunning(script: string, os: string | undefined): { command: string; args: string[] } {
  if (os === 'windows') return { command: 'powershell.exe', args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script] };
  return { command: 'sh', args: ['-c', 'exec "${SHELL:-sh}" -c "$1"', 'sh', script] };
}
