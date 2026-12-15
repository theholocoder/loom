import { notificationKindOf, type NotificationSettings, type Session, type WaitingReason } from '../shared/api';
import { splitDetails } from '../shared/errors';

export interface DesktopNotification {
  title: string;
  body: string;
  onClick: () => void;
}

export interface NotificationsOptions {
  settings: () => NotificationSettings;
  session: (id: number) => Session | undefined;
  projectName: (id: number) => string;
  inView: (id: number) => boolean;
  show: (notification: DesktopNotification) => void;
  open: (id: number) => void;
}

const MAX_ERROR_LENGTH = 120;

export class Notifications {
  constructor(private readonly options: NotificationsOptions) {}

  news(id: number, reason: WaitingReason): void {
    const kind = notificationKindOf(reason);
    if (!kind || !this.options.settings()[kind]) return;
    const session = this.options.session(id);
    if (!session || this.options.inView(id) || leftToItsLead(session, reason)) return;
    this.options.show({ title: session.title, body: `${this.options.projectName(session.projectId)}: ${newsOf(session, reason)}`, onClick: () => this.options.open(id) });
  }
}

function leftToItsLead(session: Session, reason: WaitingReason): boolean {
  return session.leadId !== undefined && reason !== 'approval';
}

function newsOf(session: Session, reason: WaitingReason): string {
  switch (reason) {
    case 'finished':
      return 'Finished';
    case 'error':
      return session.error ? `Stopped on an error: ${cut(splitDetails(session.error).message)}` : 'Stopped on an error';
    case 'question':
      return 'Asks you a question';
    case 'approval':
      return 'Needs your approval';
    case 'feedback':
      return 'New feedback on its Merge request';
    case 'unsaved-work':
      return `Its Merge request was ${session.mergeRequestState === 'closed' ? 'closed' : 'merged'}, with unsaved work in its worktree`;
    case 'stuck':
      return 'Stuck: its agent has gone quiet';
    case 'stopped':
      return 'Stopped';
    case 'interrupted':
      return 'Interrupted';
  }
}

function cut(text: string): string {
  const line = text.trim().split('\n')[0]!;
  return line.length > MAX_ERROR_LENGTH ? `${line.slice(0, MAX_ERROR_LENGTH - 1)}…` : line;
}
