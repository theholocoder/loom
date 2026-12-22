import { EyeOff, LoaderCircle, RotateCw, SendHorizontal, Square, SquareTerminal, Undo2 } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { userCommandOutcomeText, type UserCommandDelivery, type UserCommandItem } from '../shared/api';

const LINES_WHEN_FOLDED = 12;

const DELIVERY: Record<UserCommandDelivery, string> = {
  held: 'Goes with your next message',
  excluded: 'Not sent to the agent',
  sent: 'Sent to the agent',
};

export interface UserCommandActions {
  stop: (itemId: number) => void;
  hold: (itemId: number, held: boolean) => void;
  send?: () => void;
  runAgain?: (command: string) => void;
}

export function UserCommandCard({ item, actions }: { item: UserCommandItem; actions?: UserCommandActions }) {
  const [unfolded, setUnfolded] = useState(false);
  const { command, output, ended } = item;
  const lines = output.replace(/\n$/, '').split('\n');
  const long = lines.length > LINES_WHEN_FOLDED;
  const shown = long && !unfolded ? lines.slice(-LINES_WHEN_FOLDED).join('\n') : lines.join('\n');
  const failed = ended && !(ended.outcome.kind === 'exited' && ended.outcome.exitCode === 0);
  return (
    <section className={`tool user-command${failed ? ' unsuccessful' : ''}`} aria-label="User command" data-item-id={item.id}>
      <div className="user-command-head">
        <SquareTerminal className="sm" aria-hidden />
        <span className="user-command-line grow">{command}</span>
        <span className="user-command-outcome">
          {ended ? (
            userCommandOutcomeText(ended.outcome)
          ) : (
            <>
              <span className="spin">
                <LoaderCircle className="sm" />
              </span>
              Running
            </>
          )}
        </span>
        {!ended && actions && <Action icon={<Square className="sm" />} label="Stop" onClick={() => actions.stop(item.id)} />}
      </div>
      {(output || ended) && (
        <div className="tool-body">
          {long && (
            <button type="button" className="link" aria-expanded={unfolded} onClick={() => setUnfolded(!unfolded)}>
              {unfolded ? 'Show only the end' : `Show all ${lines.length} lines`}
            </button>
          )}
          {output ? <pre className="tool-output">{shown}</pre> : <div className="muted">No output.</div>}
        </div>
      )}
      {ended && (
        <div className="user-command-foot">
          <span className="muted grow">{DELIVERY[ended.delivery]}</span>
          {actions && ended.delivery === 'held' && (
            <>
              <Action icon={<EyeOff className="sm" />} label="Exclude" onClick={() => actions.hold(item.id, false)} />
              {actions.send && <Action icon={<SendHorizontal className="sm" />} label="Send to agent" onClick={actions.send} />}
            </>
          )}
          {actions && ended.delivery === 'excluded' && <Action icon={<Undo2 className="sm" />} label="Include" onClick={() => actions.hold(item.id, true)} />}
          {actions?.runAgain && <Action icon={<RotateCw className="sm" />} label="Run again" onClick={() => actions.runAgain!(command)} />}
        </div>
      )}
    </section>
  );
}

function Action({ icon, label, onClick }: { icon: ReactNode; label: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick}>
      {icon}
      {label}
    </button>
  );
}
