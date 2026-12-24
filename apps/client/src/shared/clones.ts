import type { Commands } from './api';
import { UserError } from './errors';
import type { ProjectColor } from './projects';

export type ClonePhase = 'preparing' | 'receiving' | 'resolving' | 'checking-out';

export interface CloneProgress {
  phase: ClonePhase;
  percent?: number;
}

export type ProjectClone = ({ state: 'cloning' } & CloneProgress) | { state: 'awaiting-files' } | { state: 'done'; projectId: number } | { state: 'failed'; error: string } | { state: 'gone' };

export interface IgnoredEntry {
  path: string;
  size: number;
  folder?: boolean;
  atLeast?: boolean;
}

export interface IgnoredFiles {
  entries: IgnoredEntry[];
  truncated?: boolean;
}

export interface IgnoredFileChunk {
  data: Uint8Array;
  size: number;
  executable?: boolean;
}

export interface CloneFolder {
  path: string;
  inUse: boolean;
}

export interface ClonedProject {
  name: string;
  color: ProjectColor;
  branchPrefix: string;
}

export interface CloneElsewhereParams {
  projectId: number;
  environmentId: string;
  url: string;
  path: string;
  files: Pick<IgnoredEntry, 'path' | 'folder'>[];
  session: Omit<Commands['sessions.start']['params'], 'projectId'>;
}

export type CloneElsewhereState = ({ state: 'cloning' } & CloneProgress) | { state: 'copying'; copied: number; total: number } | { state: 'starting'; clonedAs: number } | { state: 'started'; sessionId: number; clonedAs: number } | { state: 'failed'; error: string; clonedAs?: number };

export type CloneElsewhere = Pick<CloneElsewhereParams, 'projectId' | 'environmentId' | 'path'> & { id: string; prompt: string; reconnecting?: string; leftOut?: string[] } & CloneElsewhereState;

export function folderInUse(path: string): string {
  return `${path} already exists and isn't an empty folder. Pick another folder.`;
}

export function isTickedByDefault({ path, folder }: Pick<IgnoredEntry, 'path' | 'folder'>): boolean {
  const name = path.slice(path.lastIndexOf('/') + 1);
  return !folder && (name === '.env' || name.startsWith('.env.'));
}

const NETWORK_URL = /^(https|ssh):\/\/(?:([^/?#]*)@)?((?:\[[0-9a-f:.]+\]|[^\s/@:?#[\]-][^\s/@:?#[\]]*)(?::\d+)?)(\/[^?#]+)/i;
const SCP_URL = /^(?:([^\s/@:-][^\s/@:]*)@)?([^\s/@:-][^\s/@:]+):(?![:-])([^:].*)$/;
const URL_WITH_A_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;
const PASSWORD_BEFORE_A_HOST = /^[^@/]*:[^/]*@/;
const A_SCHEME_AS_HOST = /^(?:https?|ssh|file|ftps?):/i;
const PASSWORD_MARK = /:|%3a/i;
const A_FOLDER_OF_GITS_OWN = /^(?:\.*|\.git[. ]*|git~\d+)$/i;
const CONTROL_CHARACTER = /\p{Cc}/u;

const CLONE_URL_RULE = 'Loom clones over https or ssh only.';

export function cloneUrl(origin: string): string {
  const url = origin.trim();
  if (CONTROL_CHARACTER.test(url)) throw new UserError(CLONE_URL_RULE);
  const network = NETWORK_URL.exec(url);
  if (network) {
    const [, scheme, credentials, host, path] = network as unknown as [string, string, string | undefined, string, string];
    const protocol = scheme.toLowerCase();
    const user = protocol === 'ssh' ? credentials?.split(PASSWORD_MARK)[0] : undefined;
    if (user?.startsWith('-')) throw new UserError(CLONE_URL_RULE);
    return `${protocol}://${user ? `${user}@` : ''}${host}${path}`;
  }
  if (URL_WITH_A_SCHEME.test(url) || A_SCHEME_AS_HOST.test(url) || PASSWORD_BEFORE_A_HOST.test(url) || !SCP_URL.test(url)) throw new UserError(CLONE_URL_RULE);
  return url;
}

export function folderName(path: string): string {
  return path.split(/[/\\]/).filter(Boolean).at(-1) ?? '';
}

export function repositoryNameOf(url: string): string {
  const name = url
    .replace(/\/+$/, '')
    .replace(/\.git$/, '')
    .split(/[/:\\]/)
    .at(-1)!;
  const folder = name.replaceAll(/[<>"|?*]/g, '-');
  return A_FOLDER_OF_GITS_OWN.test(folder) ? 'project' : folder;
}
