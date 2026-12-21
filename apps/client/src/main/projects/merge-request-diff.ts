import type { ForgeKind, ForgeStatus, MergeRequestDiff, MergeRequestDiffFile } from '../../shared/api';
import type { BridgeCall } from '../environments/exec';
import { MAX_FILE_DIFF_CHARS } from '../sessions/diff';
import { onGitLab, runJsonList, workingCopyOf, type GitLabPlace } from './forge-cli';
import { mergeRequestForge } from './merge-requests';

export const MAX_MERGE_REQUEST_DIFF_FILES = 100;

export async function readMergeRequestDiff(call: BridgeCall, forge: ForgeStatus | undefined, workingCopy: string, number: number): Promise<MergeRequestDiff> {
  const { kind } = mergeRequestForge(forge);
  return listed(kind === 'github' ? await readGitHub(call, forge!.host!, forge!.repository!, number) : await readGitLab(call, forge!.repository!, { workingCopy }, number));
}

export async function readMergeRequestDiffOn(call: BridgeCall, { kind, host }: { kind: ForgeKind; host: string }, repository: string, number: number): Promise<MergeRequestDiff> {
  return listed(kind === 'github' ? await readGitHub(call, host, repository, number) : await readGitLab(call, repository, { host }, number));
}

function listed({ files, more }: ListedFiles): MergeRequestDiff {
  return { files, ...(more ? { moreFiles: true } : {}) };
}

interface ListedFiles {
  files: MergeRequestDiffFile[];
  more: boolean;
}

interface GitHubFile {
  filename: string;
  previous_filename?: string;
  status: 'added' | 'removed' | 'modified' | 'renamed' | 'copied' | 'changed' | 'unchanged';
  additions: number;
  deletions: number;
  /** Absent for a binary file, an empty one, and one too large for GitHub to show. */
  patch?: string;
}

async function readGitHub(call: BridgeCall, host: string, repository: string, number: number): Promise<ListedFiles> {
  // No & in an argument: see merge-request-activity.ts.
  const { listed, more } = await runJsonList(call, 'github', MAX_MERGE_REQUEST_DIFF_FILES, (limit) => ['api', '--hostname', host, `repos/${repository}/pulls/${number}/files?per_page=${limit}`]);
  if (!Array.isArray(listed)) throw new Error(`GitHub listed something other than the files of pull request #${number}.`);
  const files = (listed as GitHubFile[]).map((file) => {
    const oldPath = file.status === 'renamed' || file.status === 'copied' ? file.previous_filename : undefined;
    const change = file.status === 'removed' ? 'deleted' : file.status === 'renamed' ? 'renamed' : undefined;
    const counted = file.additions + file.deletions > 0;
    // With no patch: too large to show when it changes lines, else binary, but for a rename or mode change alone.
    const binary = file.patch === undefined && !counted && (file.status === 'added' || file.status === 'removed' || file.status === 'modified');
    return diffFile({
      path: file.filename,
      oldPath,
      change,
      added: file.additions,
      removed: file.deletions,
      binary,
      patch: file.patch,
      tooLarge: file.patch === undefined && counted,
      created: file.status === 'added',
    });
  });
  return { files, more };
}

interface GitLabDiff {
  old_path: string;
  new_path: string;
  new_file?: boolean;
  renamed_file?: boolean;
  deleted_file?: boolean;
  a_mode?: string;
  b_mode?: string;
  diff: string;
  too_large?: boolean;
}

async function readGitLab(call: BridgeCall, repository: string, place: GitLabPlace, number: number): Promise<ListedFiles> {
  // No & in an argument: see merge-request-activity.ts.
  const path = `projects/${encodeURIComponent(repository)}/merge_requests/${number}/diffs`;
  const { listed, more } = await runJsonList(call, 'gitlab', MAX_MERGE_REQUEST_DIFF_FILES, (limit) => onGitLab(place, repository, ['api', `${path}?per_page=${limit}`]), workingCopyOf(place));
  if (!Array.isArray(listed)) throw new Error(`GitLab listed something other than the diffs of merge request !${number}.`);
  const files = (listed as GitLabDiff[]).map((file) => {
    let added = 0;
    let removed = 0;
    // GitLab's diffs have no file headers: every line that starts with + or - is a change.
    for (const line of file.diff.split('\n')) {
      if (line.startsWith('+')) added++;
      else if (line.startsWith('-')) removed++;
    }
    const tooLarge = !!file.too_large;
    const modeOnly = !!file.a_mode && !!file.b_mode && file.a_mode !== file.b_mode;
    const binary = !tooLarge && (file.diff.startsWith('Binary files') || (!file.diff.trim() && !file.renamed_file && !modeOnly));
    return diffFile({
      path: file.new_path,
      oldPath: file.renamed_file ? file.old_path : undefined,
      change: file.deleted_file ? 'deleted' : file.renamed_file ? 'renamed' : undefined,
      added: binary ? 0 : added,
      removed: binary ? 0 : removed,
      binary,
      patch: binary || tooLarge ? undefined : file.diff,
      tooLarge,
      created: !!file.new_file,
    });
  });
  return { files, more };
}

function diffFile(file: {
  path: string;
  oldPath: string | undefined;
  change: MergeRequestDiffFile['change'];
  added: number;
  removed: number;
  binary: boolean;
  patch: string | undefined;
  tooLarge: boolean;
  created: boolean;
}): MergeRequestDiffFile {
  const { path, oldPath, change, added, removed, binary, patch, tooLarge, created } = file;
  const listed = { path, ...(oldPath ? { oldPath } : {}), status: 'committed' as const, ...(change ? { change } : {}), added, removed, binary };
  if (binary) return { ...listed, text: '', truncated: false };
  if (tooLarge) return { ...listed, text: '', truncated: true };
  const before = oldPath ?? path;
  const head = [`diff --git a/${before} b/${path}`, created ? '--- /dev/null' : `--- a/${before}`, change === 'deleted' ? '+++ /dev/null' : `+++ b/${path}`];
  const body = patch?.trim() ? `${patch.replace(/\n$/, '')}\n` : '';
  const text = `${head.join('\n')}\n${body}`;
  return text.length > MAX_FILE_DIFF_CHARS ? { ...listed, text: text.slice(0, MAX_FILE_DIFF_CHARS), truncated: true } : { ...listed, text, truncated: false };
}
