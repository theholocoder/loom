import { AppWindow, Brain, ChevronRight, Circle, CircleCheck, CircleCheckBig, CircleDot, CircleSlash, FilePen, FileText, Globe, ListTodo, LoaderCircle, OctagonX, Search, Sparkles, SquareTerminal, Wrench, type LucideIcon } from 'lucide-react';
import { useEffect, useId, useState, type ReactNode } from 'react';
import { toolLine, type PlanStatus, type SkillText as SkillTextRead, type ToolDiff, type ToolItem, type TranscriptItem } from '../shared/api';
import { useApi } from './api';
import { AttachmentList } from './Attachments';
import { useTheme } from './appearance';
import { TextDiffView } from './FileDiffView';
import { Markdown } from './Markdown';
import { isSkillCall, skillNameOf } from './skill-uses';

type Thinking = Extract<TranscriptItem, { kind: 'thinking' }>;
type Plan = Extract<TranscriptItem, { kind: 'plan' }>;

function Fold({ className, head, open, onToggle, children }: { className: string; head: ReactNode; open: boolean; onToggle: () => void; children: ReactNode }) {
  const body = useId();
  return (
    <div className={`tool fold ${className}`}>
      <button type="button" className="tool-head" aria-expanded={open} aria-controls={body} onClick={onToggle}>
        <ChevronRight className={`sm chev${open ? ' open' : ''}`} />
        {head}
      </button>
      {open && (
        <div className="tool-body" id={body}>
          {children}
        </div>
      )}
    </div>
  );
}

export function FoldLine({ className, label, children }: { className: string; label: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <Fold className={className} open={open} onToggle={() => setOpen(!open)} head={<span>{label}</span>}>
      {children}
    </Fold>
  );
}

export function ThinkingBlock({ item }: { item: Thinking }) {
  const [chosen, setChosen] = useState<boolean>();
  const open = chosen ?? item.streaming;
  return (
    <Fold
        className="quiet thinking"
        open={open}
        onToggle={() => setChosen(!open)}
        head={
          <>
            {item.streaming ? (
              <span className="spin">
                <LoaderCircle className="sm" />
              </span>
            ) : (
              <Brain className="sm" />
            )}
            <span className="grow">{item.streaming ? 'Thinking…' : 'Thought'}</span>
          </>
        }
      >
        <div className="thinking-text">{item.text}</div>
      </Fold>
  );
}

const STATUS = {
  running: { label: 'Running', icon: <LoaderCircle className="sm" /> },
  completed: { label: 'Completed', icon: <CircleCheckBig className="sm" /> },
  failed: { label: 'Failed', icon: <OctagonX className="sm" /> },
} as const;

export function ToolCard({ item, sessionId }: { item: ToolItem; sessionId: number }) {
  const [open, setOpen] = useState(false);
  if (isSkillCall(item)) return <SkillCard item={item} sessionId={sessionId} />;
  const { tool, what } = toolLine(item);
  return (
    <div className="tools">
      <Fold
        className={`quiet tool-call ${item.status}`}
        open={open}
        onToggle={() => setOpen(!open)}
        head={
          <>
            <span className="tool-name">{tool}</span>
            <span className="grow tool-title">{what}</span>
            {item.truncated && <span className="chip">truncated</span>}
            <StatusIcon status={item.status} />
          </>
        }
      >
        <ToolDetail item={item} />
      </Fold>
      <ToolImages calls={[item]} sessionId={sessionId} />
    </div>
  );
}

function ToolImages({ calls, sessionId }: { calls: ToolItem[]; sessionId: number }) {
  const images = calls.flatMap((call) => call.images ?? []);
  return images.length > 0 && <AttachmentList sessionId={sessionId} attachments={images} label="Screenshots" />;
}

function SkillCard({ item, sessionId }: { item: ToolItem; sessionId: number }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="tools">
      <Fold
        className={`quiet skill ${item.status}`}
        open={open}
        onToggle={() => setOpen(!open)}
        head={
          <>
            <Sparkles className="sm" aria-hidden />
            <span className="tool-name">Skill</span>
            <span className="grow tool-title">{skillNameOf(item)}</span>
            {item.status !== 'completed' && <StatusIcon status={item.status} />}
          </>
        }
      >
        <SkillText item={item} sessionId={sessionId} />
      </Fold>
    </div>
  );
}

export function SkillText({ item, sessionId }: { item: ToolItem; sessionId: number }) {
  const api = useApi();
  const [read, setRead] = useState<SkillTextRead>();
  const completed = item.status === 'completed';
  useEffect(() => {
    if (!completed) return;
    let current = true;
    api
      .invoke('sessions.skill', { id: sessionId, toolCallId: item.toolCallId })
      .catch((): SkillTextRead => ({ gone: true }))
      .then((found) => current && setRead(found));
    return () => {
      current = false;
    };
  }, [api, sessionId, item.toolCallId, completed]);
  if (item.status === 'running' || (completed && read === undefined)) return <div className="muted">Loading the skill…</div>;
  if (read && 'gone' in read) return <div className="muted">The skill's text is no longer available.</div>;
  const text = read && 'text' in read ? read.text : item.output;
  if (!text) return <div className="muted">No skill text.</div>;
  return (
    <div className="skill-text">
      <Markdown text={text} />
    </div>
  );
}

function ToolDetail({ item }: { item: ToolItem }) {
  return (
    <>
      {item.command !== undefined ? (
        <pre className="tool-output tool-command">{`$ ${item.command}`}</pre>
      ) : item.diffs?.length ? (
        <ToolDiffs diffs={item.diffs} />
      ) : (
        item.input !== undefined && (
          <>
            <div className="tool-label">Input</div>
            <pre className="tool-output">{item.input}</pre>
          </>
        )
      )}
      <div className="tool-label">Output</div>
      {item.output ? <pre className="tool-output">{item.output}</pre> : <div className="muted">{item.status === 'running' ? 'No output yet.' : 'No output.'}</div>}
    </>
  );
}

function ToolDiffs({ diffs }: { diffs: ToolDiff[] }) {
  const theme = useTheme();
  return diffs.map((diff, at) => (
    <div className="tool-diff" key={at}>
      <div className="tool-diff-path">
        <span className="tech">{diff.path}</span>
        {'tooLarge' in diff && <span>: too large to show</span>}
      </div>
      {!('tooLarge' in diff) && <TextDiffView path={diff.path} oldText={diff.oldText ?? ''} newText={diff.newText} theme={theme} />}
    </div>
  ));
}

function StatusIcon({ status }: { status: ToolItem['status'] }) {
  return (
    <span className={`tool-status ${status}${status === 'running' ? ' spin' : ''}`} role="img" aria-label={STATUS[status].label} title={STATUS[status].label}>
      {STATUS[status].icon}
    </span>
  );
}

export interface ToolRun {
  run: Array<ToolItem | Thinking>;
}

export function withRuns<P>(parts: P[], callOf: (part: P) => ToolItem | undefined, thoughtsOf: (part: P) => Thinking[] | undefined): Array<P | ToolRun> {
  const runCallOf = (part: P) => {
    const call = callOf(part);
    return call && !isSkillCall(call) ? call : undefined;
  };
  const out: Array<P | ToolRun> = [];
  let at = 0;
  while (at < parts.length) {
    if (!runCallOf(parts[at]!)) {
      out.push(parts[at++]!);
      continue;
    }
    const run: ToolRun['run'] = [];
    let end = at;
    for (; end < parts.length; end++) {
      const part = parts[end]!;
      const call = runCallOf(part);
      const thoughts = call ? undefined : thoughtsOf(part);
      if (call) run.push(call);
      else if (thoughts && end + 1 < parts.length && runCallOf(parts[end + 1]!)) run.push(...thoughts);
      else break;
    }
    if (run.length > 1) out.push({ run });
    else out.push(parts[at]!);
    at = end;
  }
  return out;
}

type Category = 'read' | 'search' | 'run' | 'edit' | 'fetch' | 'browse' | 'other';

const CATEGORY: Record<Category, { icon: LucideIcon; label: string; says: (n: number) => string }> = {
  read: { icon: FileText, label: 'Read', says: (n) => `read ${n} ${n === 1 ? 'file' : 'files'}` },
  search: { icon: Search, label: 'Searched', says: (n) => (n === 1 ? 'searched once' : `searched ${n} times`) },
  run: { icon: SquareTerminal, label: 'Ran commands', says: (n) => `ran ${n} ${n === 1 ? 'command' : 'commands'}` },
  edit: { icon: FilePen, label: 'Edited', says: (n) => `edited ${n} ${n === 1 ? 'file' : 'files'}` },
  fetch: { icon: Globe, label: 'Fetched', says: (n) => `fetched ${n} ${n === 1 ? 'page' : 'pages'}` },
  browse: { icon: AppWindow, label: 'Used the browser', says: (n) => (n === 1 ? 'used the browser once' : `used the browser ${n} times`) },
  other: { icon: Wrench, label: 'Other tools', says: (n) => `${n} other ${n === 1 ? 'call' : 'calls'}` },
};

function categoryOf(call: ToolItem): Category {
  const kind = call.toolKind ?? '';
  const name = (call.name ?? '').toLowerCase();
  if (name === 'browser') return 'browse';
  if (call.command !== undefined || kind === 'execute' || name === 'bash' || name === 'shell') return 'run';
  if (kind === 'edit' || kind === 'delete' || kind === 'move' || call.diffs?.length || /edit|write|patch/.test(name)) return 'edit';
  if (kind === 'read' || name === 'read' || name === 'list') return 'read';
  if (kind === 'search' || /grep|glob|find|search/.test(name)) return 'search';
  if (kind === 'fetch' || /fetch/.test(name)) return 'fetch';
  return 'other';
}

function filesOf(call: ToolItem): string[] {
  if (call.diffs?.length) return call.diffs.map((d) => d.path);
  if (call.subject) return call.subject.split(', ');
  return [`#${call.toolCallId}`];
}

function summaryOf(calls: ToolItem[]): { categories: Category[]; text: string } {
  const counted = new Map<Category, Set<string>>();
  for (const call of calls) {
    const category = categoryOf(call);
    const seen = counted.get(category) ?? new Set<string>();
    for (const key of category === 'read' || category === 'edit' ? filesOf(call) : [call.toolCallId]) seen.add(key);
    counted.set(category, seen);
  }
  const text = [...counted].map(([category, seen]) => CATEGORY[category].says(seen.size)).join(', ');
  return { categories: [...counted.keys()], text: text.charAt(0).toUpperCase() + text.slice(1) };
}

export function ToolRunCard({ run, live, sessionId }: { run: ToolRun['run']; live: boolean; sessionId: number }) {
  const [open, setOpen] = useState(false);
  const calls = run.filter((m): m is ToolItem => m.kind === 'tool');
  const last = calls.at(-1)!;
  const failed = calls.filter((c) => c.status === 'failed').length;
  const now = live ? (calls.findLast((c) => c.status === 'running') ?? last) : undefined;
  const { categories, text } = summaryOf(calls);
  return (
    <div className="tools">
      <Fold
        className="quiet tool-run"
        open={open}
        onToggle={() => setOpen(!open)}
        head={
          <>
            <span className="tool-run-icons">
              {categories.map((category) => {
                const Icon = CATEGORY[category].icon;
                return <Icon key={category} className="sm" aria-hidden />;
              })}
            </span>
            <span className="grow tool-title">
              {text}
              {now && (
                <span className="tool-run-now">
                  {' · '}
                  <span className="tool-name">{toolLine(now).tool}</span> {toolLine(now).what}
                </span>
              )}
            </span>
            {failed > 0 && (
              <span className="tool-run-failed">{`${failed} failed`}</span>
            )}
            <span className="muted tool-run-count">{`${calls.length} calls`}</span>
            <StatusIcon status={live ? 'running' : last.status} />
          </>
        }
      >
        {run.map((member) => (member.kind === 'tool' ? <ToolRow key={member.id} item={member} /> : <ThoughtRow key={member.id} item={member} />))}
      </Fold>
      <ToolImages calls={calls} sessionId={sessionId} />
    </div>
  );
}

function ToolRow({ item }: { item: ToolItem }) {
  const [open, setOpen] = useState(false);
  const { tool, what } = toolLine(item);
  return (
    <Fold
      className={`tool-row ${item.status}`}
      open={open}
      onToggle={() => setOpen(!open)}
      head={
        <>
          <span className="tool-name">{tool}</span>
          <span className="grow tool-title">{what}</span>
          {item.truncated && <span className="chip">truncated</span>}
          <StatusIcon status={item.status} />
        </>
      }
    >
      <ToolDetail item={item} />
    </Fold>
  );
}

function ThoughtRow({ item }: { item: Thinking }) {
  const [open, setOpen] = useState(false);
  return (
    <Fold
      className="tool-row thought"
      open={open}
      onToggle={() => setOpen(!open)}
      head={
        <>
          <Brain className="sm" aria-hidden />
          <span className="grow tool-title">{item.text.split('\n')[0]}</span>
        </>
      }
    >
      <div className="thinking-text">{item.text}</div>
    </Fold>
  );
}

const STEP: Record<PlanStatus, { label: string; icon: ReactNode }> = {
  pending: { label: 'Pending', icon: <Circle className="sm" /> },
  in_progress: { label: 'In progress', icon: <CircleDot className="sm" /> },
  completed: { label: 'Done', icon: <CircleCheck className="sm" /> },
  cancelled: { label: 'Cancelled', icon: <CircleSlash className="sm" /> },
};

export function PlanCard({ item }: { item: Plan }) {
  if (item.entries.length === 0) return null;
  const done = item.entries.filter((e) => e.status === 'completed').length;
  return (
    <div className="tools">
      <div className="tool plan" role="group" aria-label="Plan">
        <div className="tool-head">
          <ListTodo className="sm" />
          <span className="tool-name">plan</span>
          <span className="grow muted">{`${done} of ${item.entries.length} done`}</span>
        </div>
        <ul className="tool-body plan-steps">
          {item.entries.map((entry, at) => (
            <li key={at} className={`plan-step ${entry.status}`}>
              <span className="plan-status" role="img" aria-label={STEP[entry.status].label} title={STEP[entry.status].label}>
                {STEP[entry.status].icon}
              </span>
              <span>{entry.content}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
