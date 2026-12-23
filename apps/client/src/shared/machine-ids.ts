export type MachineNumber = number;

export const THIS_MACHINE: MachineNumber = 0;

const IDS_PER_MACHINE = 2 ** 32;

export function idOnMachine(machine: MachineNumber, ownId: number): number {
  return machine * IDS_PER_MACHINE + ownId;
}

export function machineOf(id: number): MachineNumber {
  return Math.floor(id / IDS_PER_MACHINE);
}

export function ownIdOf(id: number): number {
  return id % IDS_PER_MACHINE;
}
