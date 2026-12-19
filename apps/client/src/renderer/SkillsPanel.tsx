import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Session, TranscriptItem } from '../shared/api';
import { countText } from '../shared/counted';
import { useTopic } from './api';
import { useAgentCommands } from './checkout';
import { useDates } from './dates';
import { useNow } from './now';
import { skillUses, type SkillUse } from './skill-uses';

function SubagentTranscript({ sessionId, subagentId, onItems }: { sessionId: number; subagentId: string; onItems: (subagentId: string, items: readonly TranscriptItem[]) => void }) {
  const items = useTopic('subagentTranscript', { sessionId, subagentId });
  useEffect(() => {
    if (items) onItems(subagentId, items);
  }, [items, subagentId, onItems]);
  return null;
}

const TRIGGERS: Record<SkillUse['trigger'], string> = { user: 'you', agent: 'agent' };

function triggerOf(use: SkillUse): string {
  return use.bySubagent ? 'a Subagent' : TRIGGERS[use.trigger];
}

export function SkillsPanel({ session, onShow }: { session: Session; onShow?: (itemId: number) => void }) {
  const items = useTopic('transcript', { sessionId: session.id });
  const subagents = useTopic('subagents', { sessionId: session.id });
  const announced = useTopic('agentCommands', { sessionId: session.id }) ?? undefined;
  const { commands } = useAgentCommands(session.projectId, announced, session.agent);
  const [subagentItems, setSubagentItems] = useState<ReadonlyMap<string, readonly TranscriptItem[]>>(new Map());
  const keep = useCallback((subagentId: string, list: readonly TranscriptItem[]) => setSubagentItems((all) => new Map(all).set(subagentId, list)), []);
  const skills = useMemo(() => new Set(commands.filter((c) => c.kind === 'skill').map((c) => c.name)), [commands]);
  const uses = useMemo(() => skillUses(items ?? [], { skills, subagents: subagents ?? [], subagentItems }), [items, skills, subagents, subagentItems]);
  const dates = useDates();
  const now = useNow();
  return (
    <div className="skill-uses">
      {subagents?.map((s) => <SubagentTranscript key={s.id} sessionId={session.id} subagentId={s.id} onItems={keep} />)}
      {uses.length === 0 ? (
        <div className="panel-empty">No skills used yet. Skills you send with / and skills the agent loads show here.</div>
      ) : (
        <ul aria-label="Skills used">
          {uses.map((use) => {
            const by = triggerOf(use);
            const label = `${use.name}, by ${by}, ${countText(use.count, 'time')}`;
            return (
              <li key={`${use.name} ${use.trigger} ${use.bySubagent}`}>
                <button type="button" className="skill-use" aria-label={label} title="Show in conversation" disabled={use.itemId === undefined || !onShow} onClick={() => use.itemId !== undefined && onShow?.(use.itemId)}>
                  <span className="grow ellipsis tech">{use.name}</span>
                  {use.count > 1 && <span className="chip">{`×${use.count}`}</span>}
                  <span className="sub">
                    <span className={`skill-by ${use.bySubagent ? 'subagent' : use.trigger}`}>{by}</span>
                    {use.lastAt !== undefined && (
                      <time dateTime={new Date(use.lastAt).toISOString()} title={dates.full(use.lastAt)}>
                        {dates.ago(use.lastAt, now)}
                      </time>
                    )}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
