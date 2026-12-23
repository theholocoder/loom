import type { NestedSessionNotificationKind, TranscriptItem, UnsavedSession, UnsavedWork } from './api';
import { UserError } from './errors';

export const DELEGATION_INSTRUCTIONS_MAX = 10_000;

export function delegationInstructionsError(instructions: string): string | undefined {
  if (instructions.trim().length > DELEGATION_INSTRUCTIONS_MAX) return `Delegation instructions are at most ${DELEGATION_INSTRUCTIONS_MAX.toLocaleString('en')} characters.`;
}

export function checkDelegationInstructions(instructions: unknown): string {
  if (typeof instructions !== 'string') throw new Error('Delegation instructions must be text.');
  const error = delegationInstructionsError(instructions);
  if (error) throw new UserError(error);
  return instructions.trim();
}

export const DELEGATION_INSTRUCTIONS_EXAMPLE = 'For example: write the spec first, then the tasks; implement each in its own Session, then review it before telling me.';

export const NESTED_SESSIONS_DESCRIPTION = 'Every Session can start and follow Nested sessions of its own for you, so you talk to one conversation about any number of pieces of work.';

export const NOTIFIED_TURNS_MAX = 10;

export const NOTIFICATION_HAPPENED: Record<NestedSessionNotificationKind, string> = {
  finished: 'finished',
  failed: 'failed',
  question: 'asked a question',
  approval: 'is held on an Approval request',
  babysit: 'has news on its Merge request',
  message: 'got a message from you',
  merged: 'had its Merge request merged',
  closed: 'had its Merge request closed without merging',
  archived: 'was archived',
};

export function startedByNotifications(item: Extract<TranscriptItem, { kind: 'user' }>): boolean {
  return !!item.notifications?.length && !item.text && !item.attachments?.length && !item.userCommands?.length;
}

export interface HeldBack {
  unsavedWork: UnsavedWork;
  heldBack: UnsavedSession[];
}

export function heldBackTogether(heldBack: UnsavedSession[]): HeldBack {
  const works = heldBack.map((held) => held.unsavedWork);
  return { unsavedWork: { uncommitted: works.some((w) => w.uncommitted), unpushedCommits: works.reduce((sum, w) => sum + w.unpushedCommits, 0), detached: works.some((w) => w.detached) }, heldBack };
}
