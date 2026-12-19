import { ChevronRight, Sparkles, User, Workflow, type LucideIcon } from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import type { Session, TranscriptItem } from '../shared/api';
import { countText } from '../shared/counted';
import { useTopic } from './api';
import { useAgentCommands } from './checkout';
import { useDates } from './dates';
import { Markdown } from './Markdown';
import { useNow } from './now';
import { usePanelState } from './panel-context';
import { skillUses, type SkillFiring, type SkillUse, type SkillUser } from './skill-uses';
import { SkillText } from './WorkCards';

function SubagentTranscript({ sessionId, subagentId, onItems }: { sessionId: number; subagentId: string; onItems: (subagentId: string, items: readonly TranscriptItem[]) => void }) {
  const items = useTopic('subagentTranscript', { sessionId, subagentId });
  useEffect(() => {
    if (items) onItems(subagentId, items);
  }, [items, subagentId, onItems]);
  return null;
}

const USERS: Record<SkillUser, { who: string; filter: string; icon: LucideIcon }> = {
  user: { who: 'you', filter: 'You', icon: User },
  agent: { who: 'agent', filter: 'Agent', icon: Sparkles },
  subagent: { who: 'a Subagent', filter: 'Subagents', icon: Workflow },
};

type SkillFilter = SkillUser | 'all';

export function SkillsPanel({ session, onShow }: { session: Session; onShow?: (itemId: number) => void }) {
  const items = useTopic('transcript', { sessionId: session.id });
  const subagents = useTopic('subagents', { sessionId: session.id });
  const announced = useTopic('agentCommands', { sessionId: session.id }) ?? undefined;
  const { commands } = useAgentCommands(session.projectId, announced, session.agent);
  const [subagentItems, setSubagentItems] = useState<ReadonlyMap<string, readonly TranscriptItem[]>>(new Map());
  const keep = useCallback((subagentId: string, list: readonly TranscriptItem[]) => setSubagentItems((all) => new Map(all).set(subagentId, list)), []);
  const uses = useMemo(() => skillUses(items ?? [], { commands, subagents: subagents ?? [], subagentItems }), [items, commands, subagents, subagentItems]);
  const descriptions = useMemo(() => new Map(commands.filter((c) => c.kind === 'skill').map((c) => [c.name, c.description])), [commands]);
  const [chosen, setFilter] = usePanelState<SkillFilter>('skills', 'filter', 'all');
  const kinds = (Object.keys(USERS) as SkillUser[]).filter((by) => uses.some((use) => use.by === by));
  const filter = chosen !== 'all' && !kinds.includes(chosen) ? 'all' : chosen;
  const shown = filter === 'all' ? uses : uses.filter((use) => use.by === filter);
  const fired = uses.reduce((total, use) => total + use.firings.length, 0);
  return (
    <div className="skill-uses">
      {subagents?.map((s) => <SubagentTranscript key={s.id} sessionId={session.id} subagentId={s.id} onItems={keep} />)}
      {uses.length === 0 ? (
        <div className="panel-empty">No skills used yet. Skills you send with / and skills the agent loads show here.</div>
      ) : (
        <>
          <div className="skill-uses-head">
            <span className="grow">{`${countText(uses.length, 'skill')} · ${countText(fired, 'use')}`}</span>
            {kinds.length > 1 && (
              <div className="skill-filter" role="group" aria-label="Show skills used by">
                {(['all', ...kinds] as SkillFilter[]).map((by) => (
                  <button key={by} type="button" aria-pressed={filter === by} onClick={() => setFilter(by)}>
                    {by === 'all' ? 'All' : USERS[by].filter}
                  </button>
                ))}
              </div>
            )}
          </div>
          <ul aria-label="Skills used">
            {shown.map((use) => (
              <SkillRow key={`${use.by} ${use.name}`} use={use} description={descriptions.get(use.name)} sessionId={session.id} onShow={onShow} />
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function SkillRow({ use, description, sessionId, onShow }: { use: SkillUse; description: string | undefined; sessionId: number; onShow?: (itemId: number) => void }) {
  const [open, setOpen] = useState(false);
  const body = useId();
  const dates = useDates();
  const now = useNow();
  const { who, icon: Icon } = USERS[use.by];
  const count = use.firings.length;
  const lastAt = use.firings.at(-1)?.at;
  return (
    <li className={`skill-use${open ? ' open' : ''}`}>
      <button type="button" className="skill-use-head" aria-expanded={open} aria-controls={body} aria-label={`${use.name}, by ${who}, ${countText(count, 'time')}`} onClick={() => setOpen(!open)}>
        <ChevronRight className={`sm chev${open ? ' open' : ''}`} aria-hidden />
        <span className={`skill-by ${use.by}`} title={`Used by ${who}`}>
          <Icon className="sm" aria-hidden />
        </span>
        <span className="grow ellipsis tech">{use.name}</span>
        {count > 1 && <span className="chip">{`×${count}`}</span>}
        {lastAt !== undefined && (
          <time className="skill-use-time" dateTime={new Date(lastAt).toISOString()} title={dates.full(lastAt)}>
            {dates.ago(lastAt, now)}
          </time>
        )}
        <span className="skill-use-sub ellipsis">{description ?? `Used by ${who}`}</span>
      </button>
      {open && (
        <div className="skill-use-body" id={body}>
          <SkillPreview use={use} sessionId={sessionId} />
          <ul className="skill-firings" aria-label={`Uses of ${use.name}`}>
            {use.firings.map((firing, at) => (
              <Firing key={at} firing={firing} who={who} onShow={onShow} />
            ))}
          </ul>
        </div>
      )}
    </li>
  );
}

function Firing({ firing, who, onShow }: { firing: SkillFiring; who: string; onShow?: (itemId: number) => void }) {
  const dates = useDates();
  const when = firing.at === undefined ? 'At an unknown time' : dates.full(firing.at);
  const { itemId } = firing;
  return (
    <li>
      <span className="grow ellipsis">
        {firing.at !== undefined && <time dateTime={new Date(firing.at).toISOString()}>{dates.time(firing.at)}</time>}
        {firing.subagent ? ` in Subagent “${firing.subagent}”` : ` by ${who}`}
      </span>
      {itemId !== undefined && onShow && (
        <button type="button" className="link show-in-conversation" aria-label={`Show in the conversation: ${when}`} onClick={() => onShow(itemId)}>
          Show
        </button>
      )}
    </li>
  );
}

function SkillPreview({ use, sessionId }: { use: SkillUse; sessionId: number }) {
  const [whole, setWhole] = useState(false);
  const { call } = use;
  if (!call) return null;
  if (use.by === 'subagent' && !call.output) return null;
  return (
    <div className={`skill-preview${whole ? ' whole' : ''}`}>
      {use.by === 'subagent' ? (
        <div className="skill-text">
          <Markdown text={call.output!} />
        </div>
      ) : (
        <SkillText item={call} sessionId={sessionId} />
      )}
      <button type="button" className="link show-in-conversation" onClick={() => setWhole(!whole)}>
        {whole ? 'Show less' : 'Show all'}
      </button>
    </div>
  );
}
