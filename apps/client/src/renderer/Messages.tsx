import type { ReactNode } from 'react';
import { modelNameIn, type ModelChoice, type TranscriptItem } from '../shared/api';
import { AttachmentList } from './Composer';
import { formatDuration } from './Dashboard';
import { Markdown } from './Markdown';
import { MessageTime } from './MessageTimes';
import { ModelName } from './ModelPicker';
import { CopyAction } from './SessionDetails';
import type { Said, TurnWork } from './turns';
import { FoldLine, ThinkingBlock } from './WorkCards';

export function UserMessage({ item }: { item: Extract<TranscriptItem, { kind: 'user' }> }) {
  return (
    <div className="msg user" data-item-id={item.id}>
      <div className="bubble">
        {item.text && <Markdown text={item.text} flavour="user" />}
        {item.attachments && <AttachmentList attachments={item.attachments} />}
      </div>
      <div className="msg-actions">
        <MessageTime at={item.at} />
        {item.text && <CopyAction text={item.text} label="Copy message" />}
      </div>
    </div>
  );
}

export function AgentMessage({ said, by }: { said: Said[]; by?: { agent?: string; model?: string; models?: readonly ModelChoice[]; at?: number } }) {
  const text = said.flatMap((item) => (item.kind === 'agent' ? [item.text] : [])).join('\n\n');
  return (
    <div className="msg agent">
      {said.map((item) => (item.kind === 'thinking' ? <ThinkingBlock key={item.id} item={item} /> : <Markdown key={item.id} text={item.text} />))}
      {by && text && (
        <div className="msg-actions">
          <CopyAction text={text} label="Copy message" />
          {(by.agent || by.model) && (
            <span className="name">
              {by.agent}
              {by.agent && by.model && ' · '}
              {by.model && <ModelName id={by.model} name={modelNameIn(by.models, by.model)} />}
            </span>
          )}
          <MessageTime at={by.at} />
        </div>
      )}
    </div>
  );
}

export function TurnWorkFold({ part, subagents, children }: { part: TurnWork; subagents: number; children: ReactNode }) {
  const calls = part.calls.length - subagents;
  const counts = [calls && `${calls} ${calls === 1 ? 'call' : 'calls'}`, subagents && `${subagents} ${subagents === 1 ? 'Subagent' : 'Subagents'}`].filter(Boolean).join(', ');
  const worked = part.workedMs && part.workedMs >= 1000 ? `Worked for ${formatDuration(part.workedMs)}` : 'Worked';
  return (
    <FoldLine className="turn-work" label={counts ? `${worked} · ${counts}` : worked}>
      {children}
    </FoldLine>
  );
}
