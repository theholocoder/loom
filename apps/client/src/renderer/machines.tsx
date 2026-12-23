import { Monitor } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { EnvironmentStatus, Session } from '../shared/api';
import { machineOf, machineOfName, THIS_MACHINE, type MachineNumber } from '../shared/machine-ids';
import type { MachineInView } from '../shared/machines';
import { useTopic } from './api';
import { Select } from './Popover';

export const THIS_MACHINE_LABEL = 'This machine';

const NO_MACHINES: MachineInView[] = [];

export function runsHere({ id }: { id: number }): boolean {
  return machineOf(id) === THIS_MACHINE;
}

function onSameMachine(a: { id: number }, b: { id: number }): boolean {
  return machineOf(a.id) === machineOf(b.id);
}

export function useMachinesInView(): MachineInView[] {
  return useTopic('machinesInView') ?? NO_MACHINES;
}

export function machineRunning(id: number, machines: MachineInView[]): MachineInView | undefined {
  return machines.find(({ number }) => number === machineOf(id));
}

export function useMachineRunning(id: number): MachineInView | undefined {
  return machineRunning(id, useMachinesInView());
}

export function environmentIsHere(id: string): boolean {
  return machineOfName(id) === THIS_MACHINE;
}

export function sharesWorktree(a: Session, b: Session): boolean {
  return onSameMachine(a, b) && a.workingCopy.kind === 'worktree' && b.workingCopy.kind === 'worktree' && a.workingCopy.path === b.workingCopy.path;
}

export function useOwnEnvironments(): EnvironmentStatus[] | undefined {
  return useTopic('environments')?.filter(({ id }) => environmentIsHere(id));
}

export function MachineTag({ id }: { id: number }) {
  const machine = useMachineRunning(id);
  if (!machine) return null;
  return (
    <span className="row machine-tag" title={`Runs on ${machine.name}`}>
      <Monitor className="sm" aria-hidden="true" />
      <span className="ellipsis">{machine.name}</span>
    </span>
  );
}

const ALL_MACHINES = 'all';

type FilteredMachine = MachineNumber | typeof ALL_MACHINES;

export function useMachineFilter(): { shown: (sessions: Session[]) => Session[]; select: ReactNode } {
  const machines = useMachinesInView();
  const [picked, setPicked] = useState<FilteredMachine>(ALL_MACHINES);
  const filtered = machines.length > 0 && (picked === THIS_MACHINE || machines.some(({ number }) => number === picked)) ? picked : ALL_MACHINES;
  return {
    shown: (sessions) => (filtered === ALL_MACHINES ? sessions : sessions.filter(({ id }) => machineOf(id) === filtered)),
    select: machines.length > 0 && (
      <Select<FilteredMachine>
        label="Machine"
        variant="compact"
        className="machine-filter"
        icon={<Monitor className="sm" />}
        value={filtered}
        options={[{ value: ALL_MACHINES, label: 'All machines' }, { value: THIS_MACHINE, label: THIS_MACHINE_LABEL }, ...machines.map(({ number, name }) => ({ value: number, label: name }))]}
        onChange={setPicked}
      />
    ),
  };
}
