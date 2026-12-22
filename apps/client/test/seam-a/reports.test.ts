import { afterEach, describe, expect, it, vi } from 'vitest';
import { answer } from '../../src/main/answer';
import { AcpConnection } from '../../src/main/agents/acp';
import type { Channel, ChannelExit, ChannelListener } from '../../src/main/environments/channel';
import { BridgeRequestError } from '../../src/main/environments/bridge-connection';
import { exec, type BridgeCall } from '../../src/main/environments/exec';
import { commandFailure } from '../../src/main/environments/failures';
import { runForgeCli } from '../../src/main/projects/forge-cli';
import { connect } from '../../src/renderer/connect';
import type { CommandName, LoomApi } from '../../src/shared/api';
import { isExpected, UserError } from '../../src/shared/errors';
import type { PreloadedApi } from '../../src/shared/list-changes';
import { eventToSend } from '../../src/shared/reports';

const machine = { home: '/home/erin', user: 'erin', host: 'erins-laptop' };

function logged(...args: unknown[]) {
  const error = args.find((arg) => arg instanceof Error);
  const value = error ? { type: error.name, value: error.message } : { value: args.join(' '), mechanism: { type: 'generic', synthetic: true } };
  const event = { type: undefined, logger: 'console', extra: { arguments: args }, exception: { values: [value] } };
  const sent = eventToSend(event, { originalException: error ?? args.join(' ') }, machine);
  const title = sent?.exception?.values?.at(-1);
  return sent && { title: `${title?.type}: ${title?.value}`, fingerprint: sent.fingerprint, synthetic: title?.mechanism?.synthetic };
}

describe('what Loom reports of the errors it logs', () => {
  it.each([
    ['a message meant for the user', new UserError("Loom hasn't checked this Project's Forge yet.")],
    ['an agent that is not installed', new BridgeRequestError('not_found', 'claude is not on the PATH')],
    ['a command run in a folder that was removed', new BridgeRequestError('no_directory', "the folder /work/loom-fix doesn't exist")],
    ['the bridge shutting down',new BridgeRequestError('cancelled', 'the bridge is shutting down')],
    ['one of those behind another error', new Error('OpenCode could not start a session', { cause: new BridgeRequestError('cancelled', 'the bridge is shutting down') })],
  ])('leaves out %s', (_, error) => {
    expect(logged('it failed:', error)).toBeNull();
  });

  it('keeps any other, of the bridge too', () => {
    expect(logged('session check failed:', new Error('boom'))).toMatchObject({ title: 'session check failed: boom' });
    expect(logged('session check failed:', new BridgeRequestError('probe_failed', 'opencode serve did not report its URL'))).not.toBeNull();
  });

  it('leaves out an expected error nobody caught', () => {
    expect(eventToSend({ type: undefined }, { originalException: new UserError('This Session is archived.') }, machine)).toBeNull();
  });

  it('titles a failure logged as text by what went wrong, rather than by where it was logged', () => {
    expect(logged('could not start its update:', 'spawn failed')).toMatchObject({ title: 'could not start its update: spawn failed', synthetic: undefined });
  });

  it('groups failures that differ only by ids, paths and sizes', () => {
    const one = logged("could not read Session 12's transcript:", new Error('bridge sent a 20000000 byte frame for /home/erin/a, ses_1f2e'));
    const other = logged("could not read Session 7's transcript:", new Error('bridge sent a 31415926 byte frame for /home/erin/b/c, ses_99zz'));

    expect(one).toEqual(other);
    expect(one!.title).toBe("could not read Session <n>'s transcript: bridge sent a <n> byte frame for <path>, <n>");
  });

  it('separates failures that differ otherwise: what was going on, what went wrong, an exit code', () => {
    const fingerprints = [
      logged("could not read OpenCode's usage:", new Error('it exited with code 1')),
      logged("could not read OpenCode's usage:", new Error('it exited with code 127')),
      logged("could not read OpenCode's usage:", new Error('it printed something other than JSON')),
      logged('session check failed:', new Error('it exited with code 1')),
    ].map((l) => JSON.stringify(l!.fingerprint));

    expect(new Set(fingerprints).size).toBe(4);
  });

  it('tells bugs with the same message apart by where they happened', () => {
    expect(logged('session check failed:', new TypeError('x is not a function'))!.fingerprint).toContain('{{ default }}');
  });

  it('says nothing private in the title', () => {
    expect(logged('could not open /home/erin/secret for erin:', new Error('"Secret plan" is gone'))!.title).toBe('could not open <path> for <user>: "<redacted>" is gone');
  });

  it("keeps the renderer's title and group when main sends its event on", () => {
    const event = { type: undefined, logger: 'console', fingerprint: ['session check failed', 'boom'], exception: { values: [{ type: 'session check failed', value: 'boom' }] } };
    expect(eventToSend(event, {}, machine)).toMatchObject({ fingerprint: event.fingerprint, exception: event.exception });
  });
});

describe('an agent whose bridge went away', () => {
  const requestFailing = (cause: Error) => {
    let exit!: (exit: ChannelExit) => void;
    const channel = { listen: (listener: ChannelListener) => (exit = (e) => listener.onExit(e)), write: () => Promise.resolve() } as unknown as Channel;
    const asked = new AcpConnection(channel, { onNotification: () => {}, onClose: () => {} }).request('session/new', {});
    exit({ stderr: '', error: cause.message, cause });
    return asked.catch((e: unknown) => e);
  };

  it('is expected to fail when Loom or the computer shut it down, not otherwise', async () => {
    expect(isExpected(await requestFailing(new UserError('bridge exited (SIGTERM)')))).toBe(true);
    expect(isExpected(await requestFailing(new Error('bridge exited (code 2)')))).toBe(false);
  });
});

describe("what git or a Forge's CLI failing says about Loom", () => {
  const failure = (stderr: string) => commandFailure('glab mr view failed', 'glab', { path: '/usr/bin/glab', exitCode: 1, stdout: '', stderr });

  it('is expected when Loom knows why', () => {
    const error = failure('fatal: not a git repository (or any of the parent directories): .git');
    expect(error.message).toContain("glab mr view failed: it isn't in a git repository");
    expect(isExpected(error)).toBe(true);
  });

  it.each(['dial tcp: lookup\n  gitlab.example.org: no such host', 'net/http: TLS\n  handshake timeout'])('is expected when the CLI broke the reason over two lines: %j', (reason) => {
    expect(failure(`Get "https://gitlab.example.org/api/v4/user": ${reason}`)).toBeInstanceOf(UserError);
  });

  it("is unexpected when it doesn't", () => {
    expect(isExpected(failure('panic: runtime error'))).toBe(false);
  });
});

describe('a command that times out', () => {
  const rejecting =
    (error: Error): BridgeCall =>
    () =>
      Promise.reject(error);
  const rejection = (running: Promise<unknown>) => running.catch((e: unknown) => e as Error);

  it("is expected of a Forge's CLI, saying which Forge didn't answer but not that nothing was done", async () => {
    const timedOut = rejecting(new BridgeRequestError('timeout', 'glab did not finish within 1m0s'));

    const error = await rejection(runForgeCli(timedOut, 'gitlab', ['mr', 'merge', '7'], 60_000));

    expect(error).toMatchObject({ message: "GitLab didn't answer in time: Loom stopped `glab mr merge` after 60 seconds" });
    expect(logged('sessions.squashAndMerge failed:', error)).toBeNull();
  });

  it("is still reported of git, as are a Forge CLI's other bridge errors", async () => {
    const git = await rejection(exec(rejecting(new BridgeRequestError('timeout', 'git did not finish within 10s')), 'git', ['fetch'], 10_000));
    const broken = await rejection(runForgeCli(rejecting(new BridgeRequestError('exec_failed', 'permission denied')), 'github', ['pr', 'list'], 20_000));

    expect(logged('could not fetch:', git)).not.toBeNull();
    expect(logged('could not list Merge requests:', broken)).not.toBeNull();
  });
});

describe('a command the window asks for', () => {
  afterEach(() => vi.restoreAllMocks());

  const window = (invoke: () => unknown) => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const main = { invoke } as unknown as LoomApi;
    const preloaded = {
      invoke: async (command: CommandName, params: unknown) => {
        const answered = await answer(main, command, params);
        if ('error' in answered) throw new Error(answered.error);
        return answered.result;
      },
    } as unknown as PreloadedApi;
    const api = connect(preloaded);
    return { api, error };
  };

  it('is answered with its result', async () => {
    const { api, error } = window(() => Promise.resolve('en-GB'));

    expect(await api.invoke('settings.systemLocale')).toBe('en-GB');
    expect(error).not.toHaveBeenCalled();
  });

  it('rejects with the message meant for the user, which main does not log', async () => {
    const { api, error } = window(() => Promise.reject(new UserError('This Session is archived.')));

    await expect(api.invoke('sessions.list')).rejects.toThrow(/^This Session is archived\.$/);
    expect(error).not.toHaveBeenCalled();
  });

  it('has main log an unexpected error, once for the two of them', async () => {
    const unexpected = new TypeError('x is not a function');
    const { api, error } = window(() => {
      throw unexpected;
    });

    const rejection: unknown = await api.invoke('sessions.list').catch((e: unknown) => e);

    expect((rejection as Error).message).toBe('x is not a function');
    expect(error.mock.calls).toEqual([['sessions.list failed:', unexpected]]);
    expect(logged(...error.mock.calls[0]!)!.title).toBe('sessions.list failed: TypeError: x is not a function');
    expect(logged('session check failed:', rejection)).toBeNull();
  });
});
