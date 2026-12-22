import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';

export function DetailsRow({ label, Icon, title, facts, children }: { label: string; Icon: LucideIcon; title: ReactNode; facts: ReactNode; children?: ReactNode }) {
  return (
    <li className="details-row" aria-label={label}>
      <Icon className="sm muted" aria-hidden="true" />
      <div className="details-text">
        <div className="details-title">{title}</div>
        <div className="muted">{facts}</div>
      </div>
      {children}
    </li>
  );
}
