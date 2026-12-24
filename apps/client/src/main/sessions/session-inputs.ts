import { withoutUndefined } from '../../shared/objects';
import { UserError } from '../../shared/errors';
import type { AgentPick, Attachment, ExistingBranch, ExistingWorkingCopy, ForgeLink, Issue, MessageComment } from '../../shared/api';
import { diffCommentBlocks } from './diff-comment-prompt';
import type { NamedPicture } from './picked-element-prompt';

export type Message = { text: string; attachments?: Attachment[]; userCommands?: number[]; byParent?: true };

const MAX_TITLE_LENGTH = 80;

export const CONTINUE_PROMPT = 'Loom stopped while you were working. Continue where you left off.';

export const CONTINUE_AFTER_STOP_PROMPT = 'I stopped you partway. Continue where you left off.';

export const continueAfterErrorPrompt = (error: string) => `Your last run failed (${error}). Continue where you left off.`;

export function promptText(prompt: string, { attached = false, comments, pictures }: { attached?: boolean; comments?: MessageComment[]; pictures?: NamedPicture[] } = {}): string {
  if (typeof prompt !== 'string') throw new Error('A prompt must be text.');
  const text = [prompt.trim(), ...diffCommentBlocks(comments, pictures)].filter(Boolean).join('\n\n');
  if (!text && !attached) throw new UserError('A prompt needs some text.');
  return text;
}

export function sentByParent(byParent: boolean): true | undefined {
  return byParent || undefined;
}

export function messageOf({ text, attachments, userCommands, byParent }: Message): Message {
  return withoutUndefined({ text, attachments, userCommands, byParent });
}

export function checkIssue(issue: ForgeLink): void {
  if (typeof issue !== 'object' || issue === null || !Number.isInteger(issue.number) || issue.number <= 0 || !/^https?:\/\//i.test(issue.url ?? '')) {
    throw new Error('An issue needs a number and an http(s) link.');
  }
}

export function checkPick({ model, effort, primaryAgent }: { [K in keyof AgentPick]?: unknown }): void {
  if (primaryAgent !== undefined && (typeof primaryAgent !== 'string' || !primaryAgent)) throw new Error('A primary agent needs a name.');
  if (model !== undefined && (typeof model !== 'string' || !model)) throw new Error('A model needs a name.');
  if (effort !== undefined && (typeof effort !== 'string' || !effort)) throw new Error('An Effort level needs a name.');
}

export function checkExisting(existing: ExistingWorkingCopy): void {
  if (typeof existing !== 'object' || existing === null) throw new Error('An existing working copy needs a branch or a worktree.');
  if ('worktree' in existing) {
    if (typeof existing.worktree !== 'string' || !existing.worktree) throw new Error('An existing worktree needs its path.');
    return;
  }
  checkBranch(existing.branch, 'An existing branch');
}

export function checkBranch(branch: ExistingBranch | undefined, what: string): void {
  if (typeof branch?.name !== 'string' || !branch.name || branch.name.startsWith('-') || typeof branch.remote !== 'boolean') {
    throw new Error(`${what} needs a name, and whether it is on origin.`);
  }
}

export function issuePrompt(issue: Issue): string {
  const heading = `#${issue.number} ${(issue.title ?? '').trim()}`.trimEnd();
  return [`${heading}\n${issue.url}`, (issue.body ?? '').trim()].filter(Boolean).join('\n\n');
}

export function mergeRequestPrompt(cli: string): string {
  return `Open a Merge request for this branch with ${cli}, or update it if one is already open: push the branch, then write its title and description from our conversation.`;
}

export function baseNamed(name: string): ExistingBranch {
  return name.startsWith('origin/') ? { name: name.slice('origin/'.length), remote: true } : { name, remote: false };
}

export function titleOf(prompt: string): string {
  const line = prompt.split('\n', 1)[0]!.trim();
  return line.length > MAX_TITLE_LENGTH ? `${line.slice(0, MAX_TITLE_LENGTH - 1).trimEnd()}…` : line;
}

export function isSlashCommand(text: string): boolean {
  return /^\/[\w:-]+(\s|$)/.test(text);
}

export function asksToCompact(text: string): boolean {
  return /^\/compact(\s|$)/.test(text.trim());
}
