import type { FeedbackItem, LeadNotice, LeadNoticeEvent, Session, TranscriptItem, WaitingReason } from '../../shared/api';
import { withoutUndefined } from '../../shared/objects';

export const NOTICES_HEADING = 'Lead notification from Loom, not a message from the user:';

export const USERS_MESSAGE = "The user's message to you:";

const FEEDBACK: Record<FeedbackItem['kind'], string> = {
  review: 'a review',
  comment: 'a comment',
  'ci-failed': 'failed checks',
  conflicts: 'conflicts with its target branch',
  behind: 'its target branch moved on',
};

const UNSAVED_WORK = "its Merge request ended, but Loom didn't archive it: its worktree has unsaved work";

const HAPPENED: Record<Exclude<LeadNoticeEvent, 'message'>, string> = {
  finished: 'finished',
  failed: 'failed',
  question: 'asked a question, which only the user answers',
  approval: 'is held on an Approval request, which only the user answers',
  babysit: 'has news from Babysit on its Merge request',
};

type Prompt = Extract<TranscriptItem, { kind: 'user' }>;

function noticeAbout(session: Session, event: LeadNoticeEvent, detail?: string): LeadNotice {
  return withoutUndefined({ sessionId: session.id, title: session.title, event, detail });
}

function asked<K extends 'question' | 'approval'>(items: TranscriptItem[], kind: K): Extract<TranscriptItem, { kind: K }> | undefined {
  return items.findLast((item): item is Extract<TranscriptItem, { kind: K }> => item.kind === kind && item.state === 'asked');
}

function feedbackNews(items: TranscriptItem[]): string | undefined {
  const card = items.findLast((item) => item.kind === 'feedback');
  if (card?.kind !== 'feedback') return undefined;
  return [...new Set(card.items.map((item) => FEEDBACK[item.kind]))].join(', ');
}

export function noticeOf(session: Session, reason: WaitingReason, items: TranscriptItem[]): LeadNotice | undefined {
  switch (reason) {
    case 'finished':
      return noticeAbout(session, 'finished');
    case 'error':
      return noticeAbout(session, 'failed', session.error);
    case 'question':
      return noticeAbout(session, 'question', asked(items, 'question')?.message);
    case 'approval':
      return noticeAbout(session, 'approval', asked(items, 'approval')?.title);
    case 'feedback':
      return noticeAbout(session, 'babysit', feedbackNews(items));
    case 'unsaved-work':
      return noticeAbout(session, 'babysit', UNSAVED_WORK);
    default:
      return undefined;
  }
}

export function messageNotice(session: Session, text: string): LeadNotice {
  return noticeAbout(session, 'message', text);
}

function lineOf({ sessionId, title, event, detail }: LeadNotice): string {
  const session = `Session ${sessionId} “${title}”`;
  const said = event === 'message' ? `The user wrote to your ${session}` : `Your ${session} ${HAPPENED[event]}`;
  return detail ? `${said}: ${detail}` : `${said}.`;
}

export function noticesPrompt(notices: LeadNotice[], text: string): string {
  const told = [NOTICES_HEADING, ...notices.map((notice) => `- ${lineOf(notice)}`)].join('\n');
  return text ? `${told}\n\n${USERS_MESSAGE}\n\n${text}` : told;
}

export function promptTextOf({ text, notices }: Prompt): string {
  return notices ? noticesPrompt(notices, text) : text;
}
