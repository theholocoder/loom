import type { ExistingBranch } from './api';

const SLUG_SOFT_LIMIT = 40;

export const SEMANTIC_PREFIXES = ['feat', 'fix', 'refactor', 'perf', 'docs', 'test', 'build', 'ci', 'chore', 'style'];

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

export function suggestBranch(prefix: string, prompt: string): string {
  return `${prefix}/${slugOf(prompt)}`;
}

export function issueBranch(prefix: string, issue: { number: number; title: string }): string {
  return `${prefix}/${issue.number}-${slugOf(issue.title)}`;
}

export function branchName(branch: ExistingBranch): string {
  return branch.remote ? `origin/${branch.name}` : branch.name;
}

export function branchPrefixOf(prefix: string): string {
  return prefix.trim().replace(/\/+$/, '');
}

export function branchPrefixError(prefix: string): string | undefined {
  const problem = branchPrefixProblem(branchPrefixOf(prefix));
  return problem && `"${prefix}" can't be a branch prefix: ${problem}`;
}

export function branchPrefixProblem(prefix: string): string | undefined {
  if (!prefix) return 'it is empty';
  if (prefix.startsWith('-')) return "it starts with '-'";
  if (prefix === '@') return "it is '@'";
  if (/[\x00-\x20\x7f~^:?*[\\]/.test(prefix)) return 'it contains a space, a control character or one of ~ ^ : ? * [ \\';
  if (prefix.includes('..')) return "it contains '..'";
  if (prefix.includes('@{')) return "it contains '@{'";
  const parts = prefix.split('/');
  if (parts.some((part) => part === '')) return "it starts or ends with '/', or contains '//'";
  if (parts.some((part) => part.startsWith('.'))) return "a part of it starts with '.'";
  if (parts.some((part) => part.endsWith('.lock'))) return "a part of it ends with '.lock'";
  return undefined;
}

export function defaultBranchOf(branch: string): string {
  return branch.trim().replace(/^origin\//, '');
}

export function defaultBranchError(branch: string): string | undefined {
  const name = defaultBranchOf(branch);
  const problem = name ? branchNameProblem(name) : undefined;
  return problem && `"${branch.trim()}" can't be a default branch: ${problem}`;
}

export function branchNameProblem(name: string): string | undefined {
  return branchPrefixProblem(name) ?? (name.endsWith('.') ? "it ends with '.'" : undefined);
}

export function namedByModel({ smartNamesOn, startedBySession, issue, typedBranch }: { smartNamesOn: boolean; startedBySession: boolean; issue: boolean; typedBranch?: string }): { title: boolean; branch: boolean } {
  const title = smartNamesOn && !startedBySession;
  return { title, branch: title && !issue && !typedBranch?.trim() };
}

function wordsOf(text: string): string[] {
  return text.normalize('NFKD').toLowerCase().replace(/['‘’ʼ]/g, '').match(/[a-z0-9]+/g) ?? [];
}

function withoutPrefix(branch: string, prefix: string): string {
  const generic = [prefix, ...SEMANTIC_PREFIXES].find((start) => start && branch.startsWith(`${start}/`));
  return generic ? branch.slice(generic.length + 1) : branch;
}

export function branchSaysMore(branch: string, { title, issue }: { title: string; issue?: { number: number } }, prefix: string): boolean {
  const inTitle = wordsOf(title);
  const unaccented = wordsOf(title.normalize('NFD').replace(/\p{M}/gu, ''));
  const cut = title.endsWith('…') ? inTitle.pop() : undefined;
  const known = new Set([...inTitle, ...unaccented, ...(issue ? [String(issue.number)] : [])]);
  const words = wordsOf(withoutPrefix(branch, prefix));
  const unknown = words.findIndex((word) => !known.has(word));
  return unknown >= 0 && !(cut && words[unknown]!.startsWith(cut));
}
