import { Bell, ChevronRight, CirclePause, Layers, MessageSquareText, type LucideIcon } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { LeadAction, LeadNotification, LeadNotificationKind, LoomApi, Session, SessionAskItem, TranscriptItem, UnsavedSession, UnsavedWork } from '../shared/api';
import { heldBackTogether, LEAD_NOTIFICATION_HAPPENED, leadInstructionsError } from '../shared/leads';
import { useApi, useTopic } from './api';
import { useAction } from './action';
import { ApprovalCard } from './Approvals';
import { ConfirmDialog } from './ConfirmDialog';
import { QuestionCardInPlace } from './Questions';
import { WAITING } from './status-looks';
import { TextSetting } from './SettingControls';
import { useToast } from './Toast';
import type { QuietTurn } from './lead-log';
import { MessageTime } from './MessageTimes';

export const LeadIcon = Layers;

export const TAKEN_AT_NEXT_START = 'A Lead takes a change when Loom next starts its agent.';

export function LeadInstructionsSetting({ stored, placeholder, save }: { stored: string; placeholder: string; save: (api: LoomApi, instructions: string) => Promise<string> }) {
  return <TextSetting label="Lead instructions" stored={stored} multiline placeholder={placeholder} check={leadInstructionsError} save={save} />;
}

export function leadSessions(lead: Session, sessions: Session[] | undefined): Session[] {
  const archived = (s: Session) => (s.status === 'archived' ? 1 : 0);
  return (sessions ?? []).filter((s) => s.leadId === lead.id).sort((a, b) => archived(a) - archived(b) || a.createdAt - b.createdAt);
}

interface UnsavedWorkTold {
  unsavedWork?: UnsavedWork;
  heldBack?: UnsavedSession[];
}

export function useUnsavedWork(sessions: Session[] | false | undefined, told: UnsavedWorkTold | undefined): UnsavedWorkTold {
  const api = useApi();
  const [found, setFound] = useState<UnsavedSession[]>();
  const ids = sessions ? sessions.map((s) => s.id).join(',') : '';
  useEffect(() => {
    setFound(undefined);
    if (!sessions || !sessions.length) return;
    let current = true;
    void Promise.all(
      sessions.map(async ({ id, title }) => {
        const work = await api.invoke('sessions.unsavedWork', { id }).catch(() => null);
        return work ? [{ sessionId: id, title, unsavedWork: work }] : [];
      }),
    ).then((each) => current && setFound(each.flat()));
    return () => {
      current = false;
    };
  }, [api, ids]);
  if (told?.unsavedWork) return told;
  return found?.length ? heldBackTogether(found) : {};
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
  const toast = useToast();
  const { busy, error, run } = useAction();
  const make = () =>
    run(async () => {
      const made = await api.invoke('sessions.makeLead', { id: session.id });
      onClose();
      toast.show({ message: made.status === 'working' ? `${quoted(made)} is a Lead now; its agent gets the Lead tools once its run ends.` : `${quoted(made)} is a Lead now.` });
    });
  return (
    <ConfirmDialog
      id="make-lead"
      icon={<LeadIcon className="sm" />}
      title={`Make ${quoted(session)} a Lead?`}
      text="It keeps its conversation, working copy, branch and Approval mode, and gets Loom's Lead tools and instructions to start Sessions of its own: at once if its agent is idle, or once its run ends. This can't be undone."
      error={error}
      onCancel={onClose}
    >
      <button type="button" className="primary" disabled={busy} onClick={make}>
        Make Lead
      </button>
    </ConfirmDialog>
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

export type LeadFilter = 'all' | 'needs';

export function LeadFilterBar({ filter, needing, onFilter }: { filter: LeadFilter; needing: number; onFilter: (filter: LeadFilter) => void }) {
  return (
    <div className="lead-filter" role="group" aria-label="Show">
      <button type="button" aria-pressed={filter === 'all'} onClick={() => onFilter('all')}>
        All
      </button>
      <button type="button" aria-pressed={filter === 'needs'} onClick={() => onFilter('needs')}>
        Needs you ({needing})
      </button>
    </div>
  );
}

type Asked = Extract<TranscriptItem, { kind: 'user' }>;

const whoOf = (turns: QuietTurn<unknown>[]) => [...new Map(turns.flatMap((turn) => turn.asked.notifications ?? []).map((n) => [n.sessionId, n.title])).values()];

/** Turns Lead notifications started that need nothing from the user, folded behind their notes. */
export function QuietLog<P>({ turns, onOpen, children }: { turns: QuietTurn<P>[]; onOpen?: (session: Session) => void; children: (turn: QuietTurn<P>) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const body = useId();
  const latest = turns.at(-1)!;
  const count = turns.length === 1 ? '1 update' : `${turns.length} updates`;
  return (
    <div className="quiet-log" data-item-id={turns[0]!.asked.id}>
      <button type="button" className="quiet-log-head" aria-expanded={open} aria-controls={body} onClick={() => setOpen(!open)}>
        <ChevronRight className={`sm chev${open ? ' open' : ''}`} />
        <span className="quiet-log-count">{count}</span>
        <span className="quiet-log-who">{whoOf(turns).join(', ')}</span>
        <span className="quiet-log-note">{latest.note}</span>
        <MessageTime at={latest.asked.at} />
      </button>
      {open && (
        <div className="quiet-log-body" id={body}>
          {turns.map((turn) => (
            <div key={turn.asked.id} className="quiet-turn" data-item-id={turn.asked.id}>
              <LeadNotificationLabels notifications={turn.asked.notifications ?? []} onOpen={onOpen} />
              <p className="quiet-turn-note">{turn.note}</p>
              {children(turn)}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** A turn Lead notifications started that needs the user, in full, until the user writes. */
export function NeedsYouTurn({ asked, resolved, children }: { asked: Asked; resolved: boolean; children: ReactNode }) {
  return (
    <div className={resolved ? 'needs-you resolved' : 'needs-you'} data-item-id={asked.id}>
      <p className="needs-you-badge">
        <Bell className="sm" aria-hidden="true" />
        <span>Needs you</span>
      </p>
      {children}
    </div>
  );
}

export function ShowInConversation({ onShow }: { onShow: () => void }) {
  return (
    <button type="button" className="link show-in-conversation" onClick={onShow}>
      Show in conversation
    </button>
  );
}
