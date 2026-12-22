import { codePlace, type FeedbackItem, type TranscriptItem } from '../../shared/api';

export function feedbackPrompt({ url, items }: Pick<Extract<TranscriptItem, { kind: 'feedback' }>, 'url' | 'items'>, cli: string | undefined): string {
  const tool = cli ? `\`${cli}\`` : "the Forge's CLI";
  const lines = items.flatMap((item, at) => linesOf(item, at + 1));
  return [`There is new feedback on this Session's Merge request (${url}):`, '', ...lines, '', `Read the details you need with ${tool} (a whole thread, a failing check's log), fix what needs fixing, push the branch, then reply to or resolve each item on the Merge request.`].join('\n');
}

function linesOf(item: FeedbackItem, n: number): string[] {
  switch (item.kind) {
    case 'review': {
      const verdict = item.verdict === 'changes-requested' ? 'requested changes' : 'commented';
      const said = item.excerpt ? `: "${item.excerpt}"` : '';
      return [`${n}. Review by ${item.author}, who ${verdict}${said} (${item.url})`, ...item.comments.map((c) => `   - ${codePlace(c)}: "${c.excerpt}" (${c.url})`)];
    }
    case 'comment':
      return [`${n}. Comment by ${item.author}${item.path ? ` on ${codePlace(item)}` : ''}: "${item.excerpt}" (${item.url})`];
    case 'ci-failed':
      return [`${n}. CI failed:`, ...item.checks.map((check) => `   - ${check.name}${check.url ? ` (${check.url})` : ''}`)];
    case 'conflicts':
    case 'behind':
      return [`${n}. ${rebaseText(item)}`];
  }
}

const FORCE_PUSH = '`git push --force-with-lease`';

type BranchItem = Extract<FeedbackItem, { kind: 'conflicts' | 'behind' }>;

export function rebasePrompt(url: string, item: BranchItem): string {
  return `${rebaseText(item)} It is ${url}.`;
}

function rebaseText(item: BranchItem): string {
  return item.kind === 'conflicts'
    ? `The Merge request has conflicts with ${targetOf(item)}: fetch it, rebase the branch onto it resolving them, then push with ${FORCE_PUSH}.`
    : `The Merge request is behind ${targetOf(item)}, and won't be merged until it is up to date: fetch it, rebase the branch onto it, then push with ${FORCE_PUSH}.`;
}

function targetOf({ target }: BranchItem): string {
  return target ? `its target branch \`${target}\`` : 'its target branch';
}
