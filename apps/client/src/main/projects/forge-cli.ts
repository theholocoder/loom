import { FORGE_CLI, FORGE_NAMES, type ForgeKind } from '../../shared/api';
import { exec, isTimeout, type BridgeCall, type ExecResult } from '../environments/exec';
import { commandFailure } from '../environments/failures';
import { UserError, withDetails } from '../../shared/errors';

const JSON_TIMEOUT_MS = 30_000;

export async function runForgeCli(call: BridgeCall, kind: ForgeKind, args: string[], timeoutMs: number, workingCopy?: string): Promise<ExecResult> {
  const result = await answerOf(call, kind, args, timeoutMs, workingCopy);
  if (result.exitCode !== 0) throw failureOf(kind, args, result);
  return result;
}

async function answerOf(call: BridgeCall, kind: ForgeKind, args: string[], timeoutMs: number, workingCopy?: string): Promise<ExecResult> {
  const cli = FORGE_CLI[kind];
  const what = `${cli} ${args[0]} ${args[1]}`;
  return exec(call, cli, args, timeoutMs, kind === 'gitlab' ? workingCopy : undefined).catch((error: unknown) => {
    if (!isTimeout(error)) throw error;
    throw new UserError(`${FORGE_NAMES[kind]} didn't answer in time: Loom stopped \`${what}\` after ${timeoutMs / 1000} seconds`, { cause: error });
  });
}

function failureOf(kind: ForgeKind, args: string[], result: ExecResult): Error {
  const cli = FORGE_CLI[kind];
  return commandFailure(`${cli} ${args[0]} ${args[1]} failed`, cli, result);
}

export function gitHubItemQuery(host: string, repository: string, number: number, query: string): string[] {
  const slash = repository.indexOf('/');
  return ['api', 'graphql', '--hostname', host, '-f', `query=${query}`, '-f', `owner=${repository.slice(0, slash)}`, '-f', `name=${repository.slice(slash + 1)}`, '-F', `number=${number}`];
}

/** `gh api graphql` fails when GitHub refuses any part of the answer, such as an item of an organization the user isn't signed in to, yet prints the rest. */
export async function runGitHubQuery(call: BridgeCall, args: string[]): Promise<{ data: unknown; refusal?: Error }> {
  const result = await answerOf(call, 'github', args, JSON_TIMEOUT_MS);
  if (result.stdoutTruncated) throw new TruncatedOutput('gh api graphql printed more than Loom can read.');
  const data = dataIn(result.stdout);
  if (!data) throw failureOf('github', args, result);
  return { data, ...(result.exitCode === 0 ? {} : { refusal: failureOf('github', args, result) }) };
}

export async function runGitLabPage<T>(call: BridgeCall, place: GitLabPlace, repository: string, path: string, { page, size }: { page: number; size: number }): Promise<{ listed: T[]; pages: number | undefined }> {
  const args = onGitLab(place, repository, ['api', path, '--include', '--method', 'GET', '-f', `per_page=${size}`, '-f', `page=${page}`]);
  const { stdout, stdoutTruncated } = await runForgeCli(call, 'gitlab', args, JSON_TIMEOUT_MS, workingCopyOf(place));
  if (stdoutTruncated) throw new TruncatedOutput(`glab api ${path} printed more than Loom can read.`);
  const [headers = ''] = stdout.split(/\r?\n\r?\n/, 1);
  const pages = /^x-total-pages: *(\d+)/im.exec(headers)?.[1];
  return { listed: JSON.parse(stdout.slice(headers.length)) as T[], pages: pages === undefined ? undefined : Number(pages) };
}

/** Reads with ever smaller pages while one is more than Loom can read. */
export async function withSmallerPages<T>(read: (size: number) => Promise<T>): Promise<T> {
  for (const size of [100, 25]) {
    try {
      return await read(size);
    } catch (error) {
      if (!(error instanceof TruncatedOutput)) throw error;
    }
  }
  return read(5);
}

function dataIn(stdout: string): unknown {
  try {
    return (JSON.parse(stdout) as { data?: unknown }).data;
  } catch {
    return undefined;
  }
}

export class TruncatedOutput extends Error {}

export async function runJsonList(call: BridgeCall, kind: ForgeKind, size: number, argsOf: (limit: number) => string[], workingCopy?: string): Promise<{ listed: unknown; more: boolean }> {
  for (let limit = size; ; limit = Math.ceil(limit / 2)) {
    try {
      const listed = await runJson(call, kind, argsOf(limit), workingCopy, '[]');
      return { listed, more: Array.isArray(listed) && listed.length >= limit };
    } catch (error) {
      if (!(error instanceof TruncatedOutput) || limit === 1) throw error;
    }
  }
}

export async function runJson(call: BridgeCall, kind: ForgeKind, args: string[], workingCopy?: string, empty = ''): Promise<unknown> {
  const result = await runForgeCli(call, kind, args, JSON_TIMEOUT_MS, workingCopy);
  const what = `${FORGE_CLI[kind]} ${args[0]} ${args[1]}`;
  if (result.stdoutTruncated) throw new TruncatedOutput(`${what} printed more than Loom can read.`);
  try {
    return JSON.parse(result.stdout || empty);
  } catch {
    throw new Error(withDetails(`${what} printed something other than JSON`, result.stdout.slice(0, 200)));
  }
}

export type GitLabPlace = { workingCopy: string } | { host: string };

export function workingCopyOf(place: GitLabPlace): string | undefined {
  return 'workingCopy' in place ? place.workingCopy : undefined;
}

export function onGitLab(place: GitLabPlace, repository: string, args: string[]): string[] {
  if ('workingCopy' in place) return args;
  return args[0] === 'api' ? [...args, '--hostname', place.host] : [...args, '--repo', `https://${place.host}/${repository}`];
}
