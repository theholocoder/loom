import { ArrowLeft, CircleCheckBig, CircleSlash, LoaderCircle, OctagonX, Square, Workflow } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { keepsWhenSaid, modelNameIn, type ModelChoice, type Session, type Subagent, type SubagentStatus, type TranscriptItem } from '../shared/api';
import { useTopic } from './api';
import { formatDuration, formatTokens } from './Dashboard';
import { Markdown } from './Markdown';
import { AgentMessage } from './Messages';
import { withDays } from './MessageTimes';
import { ModelName } from './ModelPicker';
import { Popover } from './Popover';
import { PlanCard, ToolCard, ToolRunCard, withRuns } from './WorkCards';
import { useConversationFoot } from './conversation-foot';
import { countText } from '../shared/counted';

type Tool = Extract<TranscriptItem, { kind: 'tool' }>;

const STATUS: Record<SubagentStatus, { label: string; icon: ReactNode }> = {
  running: { label: 'Running', icon: <LoaderCircle className="sm" /> },
  completed: { label: 'Completed', icon: <CircleCheckBig className="sm" /> },
  failed: { label: 'Failed', icon: <OctagonX className="sm" /> },
  interrupted: { label: 'Stopped', icon: <CircleSlash className="sm" /> },
};

function useNow(ticking: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [ticking]);
  return now;
}

function elapsed(subagent: Subagent, now: number): string {
  return formatDuration(Math.max(0, (subagent.endedAt ?? now) - subagent.startedAt));
}

export function subagentOfCall(item: Tool, subagents: readonly Subagent[]): Subagent | undefined {
  return subagents.find((s) => s.id === item.subagentId) ?? subagents.find((s) => s.toolCallId === item.toolCallId && s.depth >= 1);
}

export function startsSubagent(item: Tool, subagents: readonly Subagent[]): boolean {
  return subagentOfCall(item, subagents) !== undefined;
}

function StatusLine({ subagent }: { subagent: Subagent }) {
  const look = STATUS[subagent.status];
  return (
    <span className={`subagent-status ${subagent.status}`}>
      <span className={subagent.status === 'running' ? 'spin' : undefined} aria-hidden="true">
        {look.icon}
      </span>
      <span>{look.label}</span>
    </span>
  );
}

export function SubagentCard({
  subagent,
  sessionModel,
  models,
  onOpen,
  onStop,
}: {
  subagent: Subagent;
  sessionModel: string | undefined;
  models: readonly ModelChoice[] | undefined;
  onOpen: () => void;
  onStop?: () => void;
}) {
  const now = useNow(subagent.status === 'running');
  const running = subagent.status === 'running';
  return (
    <div className="tools">
      <div className={`tool quiet subagent-card ${subagent.status}`} role="group" aria-label={`Subagent: ${subagent.description}`}>
        <button type="button" className="tool-head subagent-open" aria-label={`Open Subagent ${subagent.description}`} onClick={onOpen}>
          <Workflow className="sm" />
          {subagent.agent && <span className="tool-name">{subagent.agent}</span>}
          <span className="grow tool-title">{subagent.description}</span>
          {subagent.model && subagent.model !== sessionModel && (
            <span className="muted">
              <ModelName id={subagent.model} name={modelNameIn(models, subagent.model)} />
            </span>
          )}
          {!running && subagent.tokens !== undefined && <span className="muted">{formatTokens(subagent.tokens)} tokens</span>}
          <span className="muted">{elapsed(subagent, now)}</span>
          <StatusLine subagent={subagent} />
        </button>
        {running && onStop && <StopButton subagent={subagent} onStop={onStop} />}
      </div>
    </div>
  );
}

function StopButton({ subagent, onStop }: { subagent: Subagent; onStop: () => void }) {
  return (
    <button type="button" className="subagent-stop" aria-label={`Stop Subagent ${subagent.description}`} title="Stop this Subagent only" onClick={onStop}>
      <Square className="sm" />
      Stop
    </button>
  );
}

function SubagentPrompt({ from, text }: { from: string; text: string }) {
  const label = `Prompt from ${from}`;
  return (
    <section className="subagent-prompt" aria-label={label}>
      <div className="subagent-prompt-from">
        <Workflow className="sm" />
        {label}
      </div>
      <Markdown text={text} />
    </section>
  );
}

export function SubagentView({
  session,
  subagent,
  subagents,
  asking,
  onOpen,
  onBack,
  onStop,
}: {
  session: Session;
  subagent: Subagent;
  subagents: readonly Subagent[];
  asking: Extract<TranscriptItem, { kind: 'question' | 'approval' }> | undefined;
  onOpen: (subagentId: string) => void;
  onBack: (to: string | undefined) => void;
  onStop?: (subagentId: string) => void;
}) {
  const items = useTopic('subagentTranscript', { sessionId: session.id, subagentId: subagent.id }) ?? [];
  const parent = subagents.find((s) => s.id === subagent.parentId);
  const sessionModel = session.model ?? session.agentConfig?.model;
  const models = session.agentConfig?.models;
  const model = subagent.model ?? sessionModel;
  const now = useNow(subagent.status === 'running');
  const conversationParts = withRuns(
    items,
    (item) => (item.kind === 'tool' && !startsSubagent(item, subagents) ? item : undefined),
    (item) => (item.kind === 'thinking' ? [item] : undefined),
  );
  const chat = useRef<HTMLDivElement>(null);
  const foot = useConversationFoot(chat);
  useLayoutEffect(foot.goToFoot, [subagent.id]);
  return (
    <>
      <div ref={foot.attach} className="chat subagent-chat" role="log" aria-label={`Subagent ${subagent.description}`} tabIndex={-1}>
        {subagent.prompt && <SubagentPrompt from={parent ? `Subagent ${parent.description}` : session.agent} text={subagent.prompt} />}
        {withDays(conversationParts, (item) => ('run' in item || !keepsWhenSaid(item) ? undefined : item.at), (item, at, parts) =>
          'run' in item ? (
            <ToolRunCard key={item.run[0]!.id} run={item.run} live={subagent.status === 'running' && at === parts.length - 1} />
          ) : item.kind === 'agent' ? (
            <AgentMessage key={item.id} said={[item]} footer={{ at: item.at }} />
          ) : item.kind === 'thinking' ? (
            <AgentMessage key={item.id} said={[item]} />
          ) : item.kind === 'plan' ? (
            <PlanCard key={item.id} item={item} />
          ) : item.kind === 'tool' ? (
            startsSubagent(item, subagents) ? (
              <SubagentCard
                key={item.id}
                subagent={subagentOfCall(item, subagents)!}
                sessionModel={sessionModel}
                models={models}
                onOpen={() => onOpen(subagentOfCall(item, subagents)!.id)}
                onStop={onStop && (() => onStop(subagentOfCall(item, subagents)!.id))}
              />
            ) : (
              <ToolCard key={item.id} item={item} sessionId={session.id} />
            )
          ) : null,
        )}
        {items.length === 0 && <p className="muted subagent-empty">{subagent.status === 'running' ? 'Nothing yet.' : 'It said nothing.'}</p>}
        {asking && (
          <div className="interruption" role="note">
            <span>{asking.kind === 'approval' ? `It asks to ${asking.tool}: ${asking.title}.` : `It asks: ${asking.message || 'a question'}.`}</span>
            <button type="button" className="link" onClick={() => onBack(undefined)}>
              Answer it in the Session
            </button>
          </div>
        )}
      </div>
      <footer className="subagent-footer" aria-label="Subagent">
        <button type="button" className="subagent-back" aria-label={`Back to ${parent?.description ?? session.title}`} title={`Back to ${parent?.description ?? session.title}`} onClick={() => onBack(parent?.id)}>
          <ArrowLeft className="sm" />
          <span className="subagent-back-name">{parent?.description ?? session.title}</span>
        </button>
        <span className="subagent-facts">
          {subagent.agent && <span className="tool-name">{subagent.agent}</span>}
          {model && (
            <span className="muted">
              <ModelName id={model} name={modelNameIn(models, model)} />
            </span>
          )}
          <StatusLine subagent={subagent} />
          {subagent.status === 'running' && <span className="muted">{elapsed(subagent, now)}</span>}
        </span>
        <span className="grow subagent-description">{subagent.description}</span>
        {subagent.status === 'running' && onStop && <StopButton subagent={subagent} onStop={() => onStop(subagent.id)} />}
      </footer>
    </>
  );
}

export function SubagentsChip({ session, open, onToggle, onOpen }: { session: Session; open: boolean; onToggle: () => void; onOpen: (subagentId: string) => void }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const subagents = useTopic('subagents', { sessionId: session.id }) ?? [];
  const running = session.runningSubagents ?? 0;
  const count = Math.max(subagents.length, running);
  if (count === 0) return null;
  const name = countText(count, 'Subagent');
  const label = running === 0 ? name : running === count ? `${name} running` : `${name}, ${running} running`;
  return (
    <span className="g-chip">
      <button ref={trigger} type="button" title={label} aria-label={label} aria-haspopup="dialog" aria-expanded={open} onClick={onToggle}>
        <Workflow className="sm" />
        {name}
      </button>
      {open && (
        <Popover anchor={trigger} role="dialog" label="Subagents" className="subagents-popover" onClose={onToggle}>
          <ul className="subagent-list">
            {inTreeOrder(subagents).map((subagent) => (
              <li key={subagent.id} style={{ paddingLeft: `${(subagent.depth - 1) * 16}px` }}>
                <button type="button" onClick={() => onOpen(subagent.id)}>
                  {subagent.agent && <span className="tool-name">{subagent.agent}</span>}
                  <span className="grow">{subagent.description}</span>
                  <StatusLine subagent={subagent} />
                </button>
              </li>
            ))}
          </ul>
        </Popover>
      )}
    </span>
  );
}

function inTreeOrder(subagents: readonly Subagent[]): Subagent[] {
  const known = new Set(subagents.map((s) => s.id));
  const childrenOf = (parent: string | undefined) => subagents.filter((s) => (s.parentId && known.has(s.parentId) ? s.parentId : undefined) === parent);
  const walk = (parent: string | undefined): Subagent[] => childrenOf(parent).flatMap((s) => [s, ...walk(s.id)]);
  return walk(undefined);
}
