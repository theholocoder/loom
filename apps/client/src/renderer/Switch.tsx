import type { ReactNode } from 'react';

export interface SwitchState {
  status: string;
  hint: string;
  held?: boolean;
}

export function Switch({ label, icon, on, state, disabled, onSwitch }: { label: string; icon: ReactNode; on: boolean; state: SwitchState; disabled?: boolean; onSwitch: (on: boolean) => void }) {
  return (
    <>
      <span className="switch-link" aria-hidden="true" />
      <button type="button" role="switch" className="switch" aria-checked={on} aria-label={label} aria-description={state.hint} title={state.hint} disabled={disabled} onClick={() => onSwitch(!on)}>
        <span className="knob">{icon}</span>
        <span className="t">
          <b>{label}</b>
          <span className={state.held ? 'held' : undefined}>{state.status}</span>
        </span>
      </button>
    </>
  );
}
