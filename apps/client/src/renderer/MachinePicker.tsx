import { Monitor } from 'lucide-react';
import type { MachineNumber } from '../shared/machine-ids';
import { Select } from './Popover';

export interface MachineChoice {
  number: MachineNumber;
  name: string;
  detail?: string;
  problem?: string;
}

export function MachinePicker({ machines, picked, onPick }: { machines: MachineChoice[]; picked: MachineNumber; onPick: (number: MachineNumber) => void }) {
  return (
    <Select<MachineNumber>
      label="Machine"
      variant="compact"
      icon={<Monitor className="sm" />}
      value={picked}
      options={machines.map(({ number, name, detail, problem }) => ({ value: number, label: name, description: problem ?? detail, disabled: problem !== undefined }))}
      onChange={onPick}
      repicks
    />
  );
}
