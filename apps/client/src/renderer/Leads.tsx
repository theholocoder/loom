import { CirclePause, Layers, MessageSquareText, type LucideIcon } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { LeadAction, LeadNotification, LeadNotificationKind, LoomApi, Session, SessionAskItem } from '../shared/api';
import { LEAD_NOTIFICATION_HAPPENED, leadInstructionsError } from '../shared/leads';
import { useApi, useTopic } from './api';
import { ErrorAlert, useAction } from './action';
import { ApprovalCard } from './Approvals';
import { QuestionCardInPlace } from './Questions';
import { WAITING } from './status-looks';
import { TextSetting } from './SettingControls';
import { useToast } from './Toast';

export const LeadIcon = Layers;

export const TAKEN_AT_NEXT_START = 'A Lead takes a change when Loom next starts its agent.';

export function LeadInstructionsSetting({ stored, placeholder, save }: { stored: string; placeholder: string; save: (api: LoomApi, instructions: string) => Promise<string> }) {
  return <TextSetting label="Lead instructions" stored={stored} multiline placeholder={placeholder} check={leadInstructionsError} save={save} />;
}

export function leadSessionsOf(lead: Session, sessions: Session[], viewedId?: number): Session[] {
  const listed = (s: Session) => lead.status === 'archived' || s.status !== 'archived' || s.id === viewedId;
  return sessions.filter((s) => s.leadId === lead.id && listed(s)).sort((a, b) => a.createdAt - b.createdAt);
}

const quoted = (session: Session) => `“${session.title}”`;

const DONE: Record<LeadAction['kind'], string> = { messaged: 'sent a message to', stopped: 'stopped', archived: 'archived' };

const openAction = (session: Session | undefined, open: (session: Session) => void) => session && { action: { label: 'Open', run: () => open(session) } };

export function useLeadToasts(open: (session: Session) => void) {
  useStartedByLeads(open);
  useDoneByLeads(open);
}

function useDoneByLeads(open: (session: Session) => void) {
  const action = useTopic('leadAction');
  const sessions = useTopic('sessions');
  const toast = useToast();
  useEffect(() => {
    if (!action) return;
    const lead = sessions?.find((s) => s.id === action.leadId);
    const session = sessions?.find((s) => s.id === action.sessionId);
    if (!session) return;
    toast.show({ message: `${lead ? quoted(lead) : 'A Lead'} ${DONE[action.kind]} ${quoted(session)}.`, ...openAction(session, open) });
  }, [action]);
}

function useStartedByLeads(open: (session: Session) => void) {
  const sessions = useTopic('sessions');
  const toast = useToast();
  const known = useRef<Set<number>>(undefined);
  useEffect(() => {
    if (!sessions) return;
    const before = known.current;
    known.current = new Set(sessions.map((s) => s.id));
    if (!before) return;
    const started = sessions.filter((s) => s.leadId !== undefined && !before.has(s.id));
    if (started.length === 0) return;
    const leads = new Set(started.map((s) => s.leadId));
    const lead = leads.size === 1 ? sessions.find((s) => s.id === started[0]!.leadId) : undefined;
    const who = lead ? quoted(lead) : leads.size === 1 ? 'A Lead' : 'Leads';
    const only = started.length === 1 ? started[0] : undefined;
    toast.show({ message: `${who} started ${only ? quoted(only) : `${started.length} Sessions`}.`, ...openAction(only, open) });
  }, [sessions]);
}

const waitingLook = (reason: 'finished' | 'error' | 'question' | 'approval' | 'feedback') => ({ icon: WAITING[reason].icon, className: `st-waiting-${reason}` });

const NOTIFICATION_LOOKS: Record<LeadNotificationKind, { icon: LucideIcon; className: string }> = {
  finished: waitingLook('finished'),
  failed: waitingLook('error'),
  question: waitingLook('question'),
  approval: waitingLook('approval'),
  babysit: waitingLook('feedback'),
  message: { icon: MessageSquareText, className: 'muted' },
};

export function LeadNotificationLabels({ notifications, onOpen }: { notifications: LeadNotification[]; onOpen?: (session: Session) => void }) {
  const sessions = useTopic('sessions');
  return (
    <div className="lead-notifications">
      {notifications.map((notification, at) => {
        const { icon: Icon, className } = NOTIFICATION_LOOKS[notification.kind];
        const session = sessions?.find((s) => s.id === notification.sessionId);
        const name = session?.title ?? notification.title;
        return (
          <p key={at} className="lead-notification">
            <span className={className}>
              <Icon className="sm" aria-hidden="true" />
            </span>
            {session && onOpen ? (
              <button type="button" className="link who" onClick={() => onOpen(session)}>
                {name}
              </button>
            ) : (
              <span className="who">{name}</span>
            )}
            <span>{LEAD_NOTIFICATION_HAPPENED[notification.kind]}</span>
          </p>
        );
      })}
    </div>
  );
}

export function canMakeLead(session: Session, leadsOn: boolean): boolean {
  return leadsOn && !session.lead && session.leadId === undefined && session.status !== 'archived';
}

export function useMakeLead(): { ask: (session: Session) => void; dialog: ReactNode } {
  const [asked, setAsked] = useState<Session>();
  const dialog = asked && <MakeLeadDialog key={asked.id} session={asked} onClose={() => setAsked(undefined)} />;
  return { ask: setAsked, dialog };
}

function MakeLeadDialog({ session, onClose }: { session: Session; onClose: () => void }) {
  const api = useApi();
  const { busy, error, run } = useAction();
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => cancel.current?.focus(), []);
  const make = () =>
    run(async () => {
      await api.invoke('sessions.makeLead', { id: session.id });
      onClose();
    });
  return (
    <div className="scrim" onKeyDown={(e) => e.key === 'Escape' && onClose()}>
      <div className="card modal" role="alertdialog" aria-modal="true" aria-labelledby="make-lead-title" aria-describedby="make-lead-text">
        <div className="card-head">
          <LeadIcon className="sm" />
          <h3 id="make-lead-title">Make {quoted(session)} a Lead?</h3>
        </div>
        <p id="make-lead-text">
          It keeps its conversation, working copy, branch and Approval mode, and gets Loom's Lead tools and instructions to start Sessions of its own: at once if its agent is idle,
          or once its run ends. This can't be undone.
        </p>
        <ErrorAlert error={error} />
        <div className="row modal-actions">
          <button ref={cancel} type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="primary" disabled={busy} onClick={make}>
            Make Lead
          </button>
        </div>
      </div>
    </div>
  );
}

export function BecameLead() {
  return (
    <div className="day-divider lead-divider" role="separator" aria-label="Became a Lead">
      <LeadIcon className="sm" aria-hidden="true" />
      <span>Became a Lead</span>
    </div>
  );
}

export function NotificationsPaused({ turns }: { turns: number }) {
  return (
    <div className="interruption" role="note">
      <CirclePause className="sm" />
      <span>Lead notifications paused after {turns} turns in a row without a message from you. Your next message resumes them.</span>
    </div>
  );
}

export function SessionAskCard({ item, onOpen }: { item: SessionAskItem; onOpen?: (session: Session) => void }) {
  const api = useApi();
  const session = useTopic('sessions')?.find((s) => s.id === item.sessionId);
  const { sessionId, ask } = item;
  const name = session?.title ?? item.title;
  const { icon: Icon, className } = NOTIFICATION_LOOKS[ask.kind];
  const from = (
    <p className="session-ask-from">
      <span className={className}>
        <Icon className="sm" aria-hidden="true" />
      </span>
      <b>{name}</b>
      <span className="muted">{ask.state === 'asked' ? 'asks you' : 'asked you'}</span>
      {session && onOpen && (
        <>
          <span className="muted" aria-hidden="true">
            ·
          </span>
          <button type="button" className="link" aria-label={`Open ${name}`} onClick={() => onOpen(session)}>
            open
          </button>
        </>
      )}
    </p>
  );
  if (ask.kind === 'approval') {
    return (
      <ApprovalCard
        item={ask}
        label={`Approval request from ${name}`}
        from={from}
        onDecide={(decision, message) => api.invoke('sessions.approve', { id: sessionId, itemId: ask.id, decision, ...(message ? { message } : {}) })}
      />
    );
  }
  return <QuestionCardInPlace item={ask} label={`Question from ${name}`} from={from} onAnswer={(itemId, answer) => api.invoke('sessions.answer', { id: sessionId, itemId, answer })} />;
}
