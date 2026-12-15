import type { LeadNotificationKind, TranscriptItem, UnsavedSession, UnsavedWork } from './api';
import { UserError } from './errors';

export const LEAD_INSTRUCTIONS_MAX = 10_000;

export function leadInstructionsError(instructions: string): string | undefined {
  if (instructions.trim().length > LEAD_INSTRUCTIONS_MAX) return `Lead instructions are at most ${LEAD_INSTRUCTIONS_MAX.toLocaleString('en')} characters.`;
}

export function checkLeadInstructions(instructions: unknown): string {
  if (typeof instructions !== 'string') throw new Error('Lead instructions must be text.');
  const error = leadInstructionsError(instructions);
  if (error) throw new UserError(error);
  return instructions.trim();
}

export const LEAD_INSTRUCTIONS_EXAMPLE = 'For example: write the spec first, then the tasks; implement each in its own Session, then review it before telling me.';

export const LEAD_DESCRIPTION = 'A Lead is a Session that starts and follows Sessions of its own for you, so you talk to one conversation about any number of pieces of work.';

export const LEAD_NOTIFIED_TURNS_MAX = 10;

export const LEAD_NOTIFICATION_HAPPENED: Record<LeadNotificationKind, string> = {
  finished: 'finished',
  failed: 'failed',
  question: 'asked a question',
  approval: 'is held on an Approval request',
  babysit: 'has news on its Merge request',
  message: 'got a message from you',
};

export function startedByNotifications(item: Extract<TranscriptItem, { kind: 'user' }>): boolean {
  return !!item.notifications?.length && !item.text && !item.attachments?.length;
}

export interface HeldBack {
  unsavedWork: UnsavedWork;
  heldBack: UnsavedSession[];
}

export function heldBackTogether(heldBack: UnsavedSession[]): HeldBack {
  const works = heldBack.map((held) => held.unsavedWork);
  return { unsavedWork: { uncommitted: works.some((w) => w.uncommitted), unpushedCommits: works.reduce((sum, w) => sum + w.unpushedCommits, 0), detached: works.some((w) => w.detached) }, heldBack };
}
