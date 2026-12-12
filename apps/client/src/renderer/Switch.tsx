import type { ReactNode } from 'react';

/** A labelled switch: its name, whether it is on, and what that means, shown under it. */
export function Switch({ label, icon, on, hint, disabled, onSwitch }: { label: string; icon: ReactNode; on: boolean; hint: string; disabled?: boolean; onSwitch: (on: boolean) => void }) {
  return (
    <button type="button" role="switch" className="switch" aria-checked={on} aria-label={label} aria-description={hint} title={hint} disabled={disabled} onClick={() => onSwitch(!on)}>
      <span className="track" aria-hidden="true">
        <span />
      </span>
      <span className="t">
        <b>
          {icon}
          {label}
        </b>
        <span>{hint}</span>
      </span>
    </button>
  );
}
