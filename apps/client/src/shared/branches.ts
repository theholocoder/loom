// Naming the branches Loom creates for worktree Sessions. Shared so the
// composer shows the name main will use.
import type { ExistingBranch } from './api';

const SLUG_SOFT_LIMIT = 40;

const FILLER_WORDS = new Set(['the', 'a', 'an', 'of', 'to', 'in', 'on', 'at', 'for', 'and', 'or', 'with', 'from', 'into', 'by', 'as', 'please']);

const OPENERS = [
  'hey',
  'hi',
  'hello',
  'so',
  'please',
  'lets',
  'can you',
  'could you',
  'would you',
  'will you',
  'i want you to',
  'i need you to',
  'id like you to',
  'i would like you to',
  'i want to',
  'i need to',
  'id like to',
  'i would like to',
  'we need to',
  'we should',
].map((opener) => opener.split(' '));

function withoutOpeners(words: string[]): string[] {
  const opener = OPENERS.find((phrase) => phrase.every((word, i) => words[i] === word));
  return opener ? withoutOpeners(words.slice(opener.length)) : words;
}

/**
 * A branch-safe slug of the first line of `text`: its words but the opening
 * pleasantries and the filler ones (a hyphenated word counting as one), as
 * lowercase ASCII letters and digits joined by `-`. The word that reaches
 * SLUG_SOFT_LIMIT characters is kept whole and the ones after it dropped;
 * only a word longer than that is cut. `session` when nothing is left.
 */
export function slugOf(text: string): string {
  const all = (text.split('\n', 1)[0] ?? '')
    .normalize('NFKD')
    .toLowerCase()
    .replace(/['‘’ʼ]/g, '')
    .split(/[^a-z0-9-]+/)
    .map((word) => word.replace(/^-+|-+$/g, ''))
    .filter(Boolean);
  const meaningful = withoutOpeners(all).filter((word) => !FILLER_WORDS.has(word));
  const words = (meaningful.length ? meaningful : all).flatMap((word) => word.split(/-+/));
  let slug = '';
  for (const word of words) {
    if (slug.length >= SLUG_SOFT_LIMIT) break;
    const clipped = word.slice(0, SLUG_SOFT_LIMIT);
    slug = slug ? `${slug}-${clipped}` : clipped;
  }
  return slug || 'session';
}

/** The branch Loom suggests for a worktree Session: `<prefix>/<slug of the prompt>`. */
export function suggestBranch(prefix: string, prompt: string): string {
  return `${prefix}/${slugOf(prompt)}`;
}

/** The branch Loom suggests for a worktree Session started from an issue: `<prefix>/<issue#>-<slug of its title>`. */
export function issueBranch(prefix: string, issue: { number: number; title: string }): string {
  return `${prefix}/${issue.number}-${slugOf(issue.title)}`;
}

/** How git names a branch on `origin` or a local one: `origin/<name>`, or its name. */
export function branchName(branch: ExistingBranch): string {
  return branch.remote ? `origin/${branch.name}` : branch.name;
}

/**
 * The branch prefix the user meant by `prefix`: trimmed, without the trailing
 * `/` Loom adds itself between the prefix and the rest of the branch name.
 */
export function branchPrefixOf(prefix: string): string {
  return prefix.trim().replace(/\/+$/, '');
}

/** Why `prefix`, as the user typed it, can't be a branch prefix, as a sentence; undefined if it can. */
export function branchPrefixError(prefix: string): string | undefined {
  const problem = branchPrefixProblem(branchPrefixOf(prefix));
  return problem && `"${prefix}" can't be a branch prefix: ${problem}`;
}

/**
 * Why git would refuse `<prefix>/<slug>` as a branch name, following
 * `git check-ref-format --branch`; undefined if it wouldn't.
 */
export function branchPrefixProblem(prefix: string): string | undefined {
  if (!prefix) return 'it is empty';
  if (prefix.startsWith('-')) return "it starts with '-'";
  if (prefix === '@') return "it is '@'";
  // Control characters and DEL, then the characters git reserves.
  if (/[\x00-\x20\x7f~^:?*[\\]/.test(prefix)) return 'it contains a space, a control character or one of ~ ^ : ? * [ \\';
  if (prefix.includes('..')) return "it contains '..'";
  if (prefix.includes('@{')) return "it contains '@{'";
  const parts = prefix.split('/');
  if (parts.some((part) => part === '')) return "it starts or ends with '/', or contains '//'";
  if (parts.some((part) => part.startsWith('.'))) return "a part of it starts with '.'";
  if (parts.some((part) => part.endsWith('.lock'))) return "a part of it ends with '.lock'";
  return undefined;
}

/**
 * The default branch the user meant by `branch`: trimmed, without an
 * `origin/` in front, as Loom looks for it on `origin` itself. Empty for
 * git's own.
 */
export function defaultBranchOf(branch: string): string {
  return branch.trim().replace(/^origin\//, '');
}

/** Why `branch`, as the user typed it, can't be a Project's default branch, as a sentence; undefined if it can, or is empty (git's own). */
export function defaultBranchError(branch: string): string | undefined {
  const name = defaultBranchOf(branch);
  const problem = name ? branchNameProblem(name) : undefined;
  return problem && `"${branch.trim()}" can't be a default branch: ${problem}`;
}

/**
 * Why git would refuse `name` as a branch name, following
 * `git check-ref-format --branch`; undefined if it wouldn't.
 */
export function branchNameProblem(name: string): string | undefined {
  return branchPrefixProblem(name) ?? (name.endsWith('.') ? "it ends with '.'" : undefined);
}
