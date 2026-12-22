import { failedChecks, type MergeRequestCi, type MergeRequestDetails, type MergeRequestProblem, type MergeRequestReview, type ReviewVerdict } from '../shared/api';

export function standingReviews(verdict: ReviewVerdict, reviews: MergeRequestReview[]): MergeRequestReview[] {
  const last = new Map<string, MergeRequestReview>();
  for (const review of reviews) if (review.verdict !== 'commented') last.set(review.author, review);
  return [...last.values()].filter((review) => review.verdict === verdict);
}

export function changesRequestedBy(reviews: MergeRequestReview[]): string[] {
  return standingReviews('changes-requested', reviews).map(({ author }) => author);
}

export function wantsChanges({ approval, reviews }: MergeRequestDetails): boolean {
  return approval.needs === 'changes' || changesRequestedBy(reviews).length > 0;
}

export function redProblems(details: MergeRequestDetails, ci: MergeRequestCi | undefined): MergeRequestProblem[] {
  return [...(failedChecks(ci).length ? ['checks' as const] : []), ...(details.branch === 'conflicts' ? ['conflicts' as const] : []), ...(wantsChanges(details) ? ['reviews' as const] : [])];
}

export function mergeBlockedBy(details: MergeRequestDetails, ref: string, forgeName: string): string | undefined {
  if (details.draft) return `${ref} is a draft: mark it ready on ${forgeName} first.`;
  if (!details.head) return `${forgeName} didn't say which commit ${ref} is at.`;
  if (details.branch === 'conflicts') return `${ref} has conflicts with ${details.targetBranch}: resolve them first.`;
  if (details.branch === 'behind') return `${ref} is behind ${details.targetBranch}: rebase it first.`;
  if (details.approval.needs === 'approval') return `${ref} needs an approval first.`;
  if (details.approval.needs === 'changes') return `${forgeName} won't merge ${ref} while changes are requested.`;
  return undefined;
}
