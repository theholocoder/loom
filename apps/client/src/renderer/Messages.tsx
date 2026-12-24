import { CircleX, GitFork, Reply, ShieldCheck, ShieldOff, SquareTerminal, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { modelNameIn, type ModelChoice, type Session, type TranscriptItem } from '../shared/api';
import { withElementsFolded } from '../shared/picked-elements';
import { AgentAttachmentList, AttachmentGallery, AttachmentList, InlineImages, shownImageId, type ImageSource, type ShownImage } from './Attachments';
import { formatDuration } from './Dashboard';
import { NotificationLabels, SentByParentLabel } from './NestedSessions';
import { Markdown } from './Markdown';
import { MessageTime } from './MessageTimes';
import { ModelName } from './ModelPicker';
import { CopyAction, IconAction } from './SessionDetails';
import { outcomesOf, type Said, type TurnWork } from './turns';
import { FoldLine, ThinkingBlock } from './WorkCards';

export function UserMessage({ sessionId, parentId, item, onFork, onOpenSession }: { sessionId: number; parentId?: number; item: Extract<TranscriptItem, { kind: 'user' }>; onFork?: () => void; onOpenSession?: (session: Session) => void }) {
  const notifications = item.notifications && <NotificationLabels notifications={item.notifications} onOpen={onOpenSession} />;
  if (notifications && !item.text && !item.attachments && !item.userCommands) return <div data-item-id={item.id}>{notifications}</div>;
  return (
    <div className="msg user" data-item-id={item.id}>
      {item.byParent && parentId !== undefined && <SentByParentLabel parentId={parentId} onOpen={onOpenSession} />}
      {notifications}
      <div className="bubble">
        {item.text && <Markdown text={withElementsFolded(item.text)} flavour="user" />}
        {item.attachments && <AttachmentList sessionId={sessionId} attachments={item.attachments} />}
        {item.userCommands && <UserCommandsCount count={item.userCommands.length} />}
      </div>
      <div className="msg-actions">
        <MessageTime at={item.at} />
        {item.text && <CopyAction text={item.text} label="Copy message" />}
        {onFork && <ForkAction onFork={onFork} />}
      </div>
    </div>
  );
}

export function UserCommandsCount({ count }: { count: number }) {
  return (
    <span className="user-commands-count">
      <SquareTerminal className="sm" aria-hidden />
      {`With ${count} command ${count === 1 ? 'result' : 'results'}`}
    </span>
  );
}

function ForkAction({ onFork }: { onFork: () => void }) {
  return <IconAction label="Fork into a new Session" icon={<GitFork />} onClick={onFork} />;
}

export function AgentMessage({
  said,
  footer,
  onReply,
  onFork,
  imageSource: source,
}: {
  said: Said[];
  footer?: { agent?: string; model?: string; models?: readonly ModelChoice[]; at?: number };
  onReply?: (text: string) => void;
  onFork?: () => void;
  imageSource?: ImageSource;
}) {
  const text = said.flatMap((item) => (item.kind === 'agent' ? [item.text] : [])).join('\n\n');
  const shownBy = (item: Said): ShownImage[] => (item.kind === 'agent' ? (item.attachments ?? []).map((image, index) => ({ itemId: item.id, index, image })) : []);
  const shown = said.flatMap(shownBy);
  return (
    <div className="msg agent">
      <AttachmentGallery ids={shown.map(shownImageId)}>
        {said.map((item) =>
          item.kind === 'thinking' ? (
            <ThinkingBlock key={item.id} item={item} />
          ) : source && item.attachments ? (
            <InlineImages key={item.id} value={{ source, images: shownBy(item) }}>
              <Markdown text={item.text} streaming={item.streaming} />
            </InlineImages>
          ) : (
            <Markdown key={item.id} text={item.text} streaming={item.streaming} />
          ),
        )}
        {source && shown.length > 0 && <AgentAttachmentList source={source} images={shown} />}
      </AttachmentGallery>
      {footer && text && (
        <div className="msg-actions">
          <CopyAction text={text} label="Copy message" />
          {onReply && <IconAction label="Reply" icon={<Reply />} onClick={() => onReply(text)} />}
          {onFork && <ForkAction onFork={onFork} />}
          {(footer.agent || footer.model) && (
            <span className="name">
              {footer.agent}
              {footer.agent && footer.model && ' · '}
              {footer.model && <ModelName id={footer.model} name={modelNameIn(footer.models, footer.model)} />}
            </span>
          )}
          <MessageTime at={footer.at} />
        </div>
      )}
    </div>
  );
}

export function TurnWorkFold({ part, subagents, children }: { part: TurnWork; subagents: number; children: ReactNode }) {
  const { failed, approved, denied } = outcomesOf(part);
  const calls = part.calls.length - subagents;
  const counts = [calls && `${calls} ${calls === 1 ? 'call' : 'calls'}`, subagents && `${subagents} ${subagents === 1 ? 'Subagent' : 'Subagents'}`].filter(Boolean).join(', ');
  const worked = part.workedMs && part.workedMs >= 1000 ? `Worked for ${formatDuration(part.workedMs)}` : 'Worked';
  return (
    <FoldLine
      className="quiet turn-work"
      label={
        <>
          {counts ? `${worked} · ${counts}` : worked}
          {failed > 0 && <WorkOutcome className="failed" icon={CircleX} text={`${failed} failed`} />}
          {approved > 0 && <WorkOutcome className="approved" icon={ShieldCheck} text={`${approved} approved`} />}
          {denied > 0 && <WorkOutcome className="denied" icon={ShieldOff} text={`${denied} denied`} />}
        </>
      }
    >
      {children}
    </FoldLine>
  );
}

function WorkOutcome({ className, icon: Icon, text }: { className: 'failed' | 'approved' | 'denied'; icon: LucideIcon; text: string }) {
  return (
    <>
      {' · '}
      <span className={`work-outcome ${className}`}>
        <Icon className="sm" aria-hidden />
        {text}
      </span>
    </>
  );
}
