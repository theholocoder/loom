import { ShieldAlert } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { APPROVAL_CATEGORIES, type ApprovalDecision, type ApprovalItem, type ApprovalState, type ApprovalActionKind } from '../shared/api';
import { AskCard, SubagentHint } from './Questions';
import { ErrorAlert, useAction } from './action';

const STATES: Record<ApprovalState, string | undefined> = {
  asked: undefined,
  approved: 'Approved once',
  'approved-session': 'Approved for this Session',
  'approved-always': 'Approved always',
  denied: 'Denied',
  expired: 'No longer asked',
};

const SHELL_TOOLS = new Set(['shell', 'bash', 'execute']);

function actionKindOf(item: ApprovalItem): ApprovalActionKind | undefined {
  return item.actionKind ?? (SHELL_TOOLS.has(item.tool.toLowerCase()) ? 'command' : undefined);
}

function titleOf(item: ApprovalItem, actionKind: ApprovalActionKind | undefined): string {
  const files = item.detail.includes('\n') ? 'these files' : 'this file';
  switch (actionKind) {
    case 'site':
      return 'Let the agent use this site?';
    case 'command':
      return 'Run this command?';
    case 'change':
      return `Change ${files}?`;
    case 'delete':
      return `Delete ${files}?`;
    case 'move':
      return 'Move files?';
    case 'read':
      return `Read ${files}?`;
    case 'tool':
      return `Use ${item.tool}?`;
    default:
      return 'Allow this action?';
  }
}

export function ApprovalCard({ item, label = 'Approval request', from, onDecide }: { item: ApprovalItem; label?: string; from?: ReactNode; onDecide: (decision: ApprovalDecision, message?: string) => Promise<void> }) {
  const asked = item.state === 'asked';
  const { busy, error, run } = useAction();
  const [message, setMessage] = useState('');
  const category = item.category ? APPROVAL_CATEGORIES[item.category] : undefined;
  const scopeId = useId();
  const actionKind = actionKindOf(item);
  const forSession = category && !item.defaultBranch ? category : actionKind === 'site' ? { label: item.detail, scope: item.detail } : undefined;
  const decide = (decision: ApprovalDecision) => run(() => onDecide(decision, decision === 'deny' && message.trim() ? message.trim() : undefined));
  return (
    <AskCard label={label} icon={<ShieldAlert className="sm" />} title={titleOf(item, actionKind)} asked={asked} state={STATES[item.state]} chip={category?.label} from={from}>
      <SubagentHint subagent={item.subagent} />
      <div className="tech approval-detail">
        {item.folder && <p className="approval-folder">{`in ${item.folder}`}</p>}
        <pre className={actionKind === 'command' ? 'approval-command' : undefined}>{item.detail}</pre>
      </div>
      {actionKind === 'site' && asked && <p className="ask-hint">It can read what this site shows and act on it, with the sign-ins the Browser Panel keeps.</p>}
      {item.defaultBranch && asked && <p className="muted ask-hint">{`A push to ${item.defaultBranch}, the default branch, always asks.`}</p>}
      {!asked && item.message && <p className="ask-hint">{`Told the agent: ${item.message}`}</p>}
      {asked && (
        <>
          <ErrorAlert error={error} />
          <div className="opts approval-actions">
            <button className="primary" type="button" disabled={busy} onClick={() => void decide('once')}>
              Approve once
            </button>
            {forSession && (
              <button type="button" aria-label={`Approve for this Session: ${forSession.label}`} aria-describedby={scopeId} disabled={busy} onClick={() => void decide('session')}>
                Approve for this Session
              </button>
            )}
            {item.always && (
              <button type="button" title={actionKind === 'site' ? 'Every Session’s agent may use this site, until you remove it in Settings' : 'Let the agent stop asking for this; how long it remembers is up to the agent'} disabled={busy} onClick={() => void decide('always')}>
                Approve always
              </button>
            )}
          </div>
          {forSession && (
            <p className="muted ask-hint" id={scopeId}>
              {actionKind === 'site' ? '“Once” lasts until the page leaves this site.' : `“For this Session” approves every request on ${forSession.scope}.`}
            </p>
          )}
          <div className="approval-deny">
            <input
              className="approval-message"
              type="text"
              aria-label="Message to the agent if you deny it"
              placeholder="Tell the agent why (optional)"
              value={message}
              disabled={busy}
              onChange={(event) => setMessage(event.target.value)}
            />
            <button className="deny" type="button" disabled={busy} onClick={() => void decide('deny')}>
              Deny
            </button>
          </div>
        </>
      )}
    </AskCard>
  );
}
