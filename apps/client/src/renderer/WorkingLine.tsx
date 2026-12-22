import { LoaderCircle } from 'lucide-react';
import type { Session } from '../shared/api';
import { useTopic } from './api';
import { formatDuration } from './Dashboard';
import { useNow } from './now';

const SECOND = 1000;
const MINUTE = 60 * SECOND;

export function WorkingLine({ session }: { session: Session }) {
  const now = useNow(SECOND);
  const lastOutput = useTopic('lastOutput', { sessionId: session.id }) ?? 0;
  const since = session.updatedAt;
  const quietMs = now - Math.max(lastOutput, since);
  return (
    <div className="working-line" role="timer" aria-live="off" aria-label="Working">
      <span className="spin">
        <LoaderCircle className="sm" />
      </span>
      <span>
        Working · {formatDuration(wholeUnits(now - since, SECOND))}
        {quietMs >= MINUTE && (
          <>
            {' · '}
            <span className="working-quiet">no output for {formatDuration(wholeUnits(quietMs, MINUTE))}</span>
          </>
        )}
      </span>
    </div>
  );
}

function wholeUnits(ms: number, unit: number): number {
  return Math.max(0, Math.floor(ms / unit) * unit);
}
