import { ShieldOff } from 'lucide-react';
import { APPROVAL_MODES } from '../shared/api';

const { label, description } = APPROVAL_MODES.full;

export function FullAccessMark({ labelled = false }: { labelled?: boolean }) {
  return (
    <span className="full-access-mark" title={labelled ? description : label} role="img" aria-label={label}>
      <ShieldOff className="sm" />
      {labelled && <span>{label}</span>}
    </span>
  );
}
