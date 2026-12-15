import { UserError } from '../../shared/errors';
import { splitCommandLine } from '../../shared/command-line';
import { isNotFound, type BridgeCall } from '../environments/exec';
import { windowsPath } from '../../shared/environment-paths';

const LAUNCH_TIMEOUT_MS = 15_000;

const PATH_PLACEHOLDER = '{path}';

export type Opener = 'editor' | 'terminal';

export interface OpenEnvironment {
  label: string;
  request: BridgeCall;
  wsl?: { distro: string; windows: OpenEnvironment };
}

export interface OpenRequest {
  opener: Opener;
  command: string;
  workingCopy: string;
  file?: string;
}

export async function openIn(environment: OpenEnvironment, request: OpenRequest): Promise<void> {
  const [program, ...rest] = splitCommandLine(request.command);
  if (program === undefined) {
    throw new UserError(request.opener === 'terminal' ? 'Set a terminal command in Settings to open a terminal.' : 'Set an editor command in Settings to open the editor.');
  }
  const { wsl } = environment;
  const onWindows = wsl && isWindowsProgram(program);
  const runIn = onWindows ? wsl.windows : environment;
  const command = onWindows && program.startsWith('/') ? windowsPath(wsl.distro, program) : program;
  const workingCopy = onWindows ? windowsPath(wsl.distro, request.workingCopy) : request.workingCopy;
  const path = request.file === undefined ? workingCopy : fileIn(workingCopy, request.file);
  // `{path}` is substituted only in the arguments, never in the program word, deliberately.
  const args = rest.map((word) => word.replaceAll(PATH_PLACEHOLDER, path));
  if (request.opener === 'editor' && !rest.some((word) => word.includes(PATH_PLACEHOLDER))) args.push(path);
  try {
    await runIn.request('launch', LAUNCH_TIMEOUT_MS, { command, args, ...(!onWindows && { cwd: workingCopy }) });
  } catch (error) {
    if (isNotFound(error)) {
      throw new UserError(`${program} isn't installed in ${runIn.label}, or isn't on your shell's PATH. Check the ${request.opener} command in Settings.`);
    }
    throw error;
  }
}

function isWindowsProgram(program: string): boolean {
  return /\.(exe|cmd|bat|com)$/i.test(program) || /^([A-Za-z]:[\\/]|\\)/.test(program);
}

function fileIn(workingCopy: string, file: string): string {
  const parts = file.split(/[\\/]+/).filter((part) => part !== '' && part !== '.');
  if (/^([\\/]|[A-Za-z]:)/.test(file) || parts.includes('..') || !parts.length) {
    throw new UserError(`"${file}" isn't in the Session's working copy`);
  }
  // Written with the working copy's own separator, for Windows-only programs.
  const separator = workingCopy.includes('\\') && !workingCopy.includes('/') ? '\\' : '/';
  return `${workingCopy.replace(/[\\/]+$/, '')}${separator}${parts.join(separator)}`;
}
