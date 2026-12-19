import type { FeedbackItem, NestedSessionNotification, NestedSessionNotificationKind, Session, TranscriptItem, WaitingReason } from '../../shared/api';
import { withoutUndefined } from '../../shared/objects';
import { isSlashCommand } from './session-inputs';

export const NOTIFICATION_HEADING = 'Nested session notification from Loom, not a message from the user:';

export const USERS_MESSAGE = "The user's message to you:";

export const PARENTS_MESSAGE = "Your Parent session's message to you:";

const FEEDBACK: Record<FeedbackItem['kind'], string> = {
  review: 'a review',
  comment: 'a comment',
  'ci-failed': 'failed checks',
  conflicts: 'conflicts with its target branch',
  behind: 'its target branch moved on',
};

const UNSAVED_WORK = "its Merge request ended, but Loom didn't archive it: its worktree has unsaved work";

const HAPPENED: Record<Exclude<NestedSessionNotificationKind, 'message'>, string> = {
  finished: 'finished',
  failed: 'failed',
  question: 'asked a question, which only the user answers',
  approval: 'is held on an Approval request, which only the user answers',
  babysit: 'has news from Babysit on its Merge request',
};

type Prompt = Extract<TranscriptItem, { kind: 'user' }>;

function notificationAbout(session: Session, kind: NestedSessionNotificationKind, detail?: string): NestedSessionNotification {
  return withoutUndefined({ sessionId: session.id, title: session.title, kind, detail });
}

function asked<K extends 'question' | 'approval'>(items: TranscriptItem[], kind: K): Extract<TranscriptItem, { kind: K }> | undefined {
  return items.findLast((item): item is Extract<TranscriptItem, { kind: K }> => item.kind === kind && item.state === 'asked');
}

function feedbackNews(items: TranscriptItem[]): string | undefined {
  const card = items.findLast((item) => item.kind === 'feedback');
  if (card?.kind !== 'feedback') return undefined;
  return [...new Set(card.items.map((item) => FEEDBACK[item.kind]))].join(', ');
}

export function notificationOf(session: Session, reason: WaitingReason, items: TranscriptItem[]): NestedSessionNotification | undefined {
  switch (reason) {
    case 'finished':
      return notificationAbout(session, 'finished');
    case 'error':
      return notificationAbout(session, 'failed', session.error);
    case 'question':
      return notificationAbout(session, 'question', asked(items, 'question')?.message);
    case 'approval':
      return notificationAbout(session, 'approval', asked(items, 'approval')?.title);
    case 'feedback':
      return notificationAbout(session, 'babysit', feedbackNews(items));
    case 'unsaved-work':
      return notificationAbout(session, 'babysit', UNSAVED_WORK);
    default:
      return undefined;
  }
}

export function messageNotification(session: Session, text: string): NestedSessionNotification {
  return notificationAbout(session, 'message', text);
}

function lineOf({ sessionId, title, kind, detail }: NestedSessionNotification): string {
  const session = `Nested session ${sessionId} “${title}”`;
  const said = kind === 'message' ? `The user wrote to your ${session}` : `Your ${session} ${HAPPENED[kind]}`;
  return detail ? `${said}: ${detail}` : `${said}.`;
}

export function notificationsPrompt(notifications: NestedSessionNotification[], text: string, heading = USERS_MESSAGE): string {
  const told = [NOTIFICATION_HEADING, ...notifications.map((notification) => `- ${lineOf(notification)}`)].join('\n');
  return text ? `${told}\n\n${heading}\n\n${text}` : told;
}

export type Sender = Pick<Session, 'id'> & Partial<Pick<Session, 'title'>>;

function senderNote(parent: Sender): string {
  const named = parent.title === undefined ? '' : ` ${JSON.stringify(parent.title)}`;
  return `[Loom: your Parent session ${parent.id}${named} sent this message, not the user.]`;
}

export function promptTextOf({ text, notifications, byParent }: Pick<Prompt, 'text' | 'notifications' | 'byParent'>, parent: Sender | undefined): string {
  const fromParent = byParent && parent && !isSlashCommand(text);
  const sent = fromParent ? `${senderNote(parent)}\n\n${text}` : text;
  return notifications ? notificationsPrompt(notifications, sent, fromParent ? PARENTS_MESSAGE : USERS_MESSAGE) : sent;
}
