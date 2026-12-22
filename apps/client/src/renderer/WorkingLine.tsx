import { LoaderCircle } from 'lucide-react';
import type { AgentRun } from '../shared/api';
import { MINUTE } from '../shared/dates';
import { useTopic } from './api';
import { formatDuration } from './Dashboard';
import { useNow } from './now';

const SECOND = 1000;

export function WorkingLine({ sessionId }: { sessionId: number }) {
  const run = useTopic('agentRun', { sessionId });
  return (
    <div className="working-line" role="timer" aria-live="off" aria-label="Working">
      <span className="spin">
        <LoaderCircle className="sm" />
      </span>
      <span>
        Working
        {run && <RunTimes run={run} />}
      </span>
    </div>
  );
}

function RunTimes({ run }: { run: AgentRun }) {
  const now = useNow(SECOND);
  const quietMs = now - run.lastOutputAt;
  return (
    <>
      {' · '}
      {formatDuration(wholeUnits(now - run.workingSince, SECOND))}
      {quietMs >= MINUTE && (
        <>
          {' · '}
          <span className="working-quiet">no output for {formatDuration(wholeUnits(quietMs, MINUTE))}</span>
        </>
      )}
    </>
  );
}

function wholeUnits(ms: number, unit: number): number {
  return Math.max(0, Math.floor(ms / unit) * unit);
}
