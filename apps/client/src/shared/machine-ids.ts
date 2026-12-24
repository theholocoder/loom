export type MachineNumber = number;

export const THIS_MACHINE: MachineNumber = 0;

export function isMachineNumber(value: unknown): value is MachineNumber {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

const IDS_PER_MACHINE = 2 ** 32;

export function idOnMachine(machine: MachineNumber, ownId: number): number {
  return machine * IDS_PER_MACHINE + ownId;
}

export function isOwnId(id: unknown): id is number {
  return Number.isInteger(id) && (id as number) >= 0 && (id as number) < IDS_PER_MACHINE;
}

export function machineOf(id: number): MachineNumber {
  return Math.floor(id / IDS_PER_MACHINE);
}

export function ownIdOf(id: number): number {
  return id % IDS_PER_MACHINE;
}

const NAMED_ON_MACHINE = /^machine:(\d+):/;

export function nameOnMachine(machine: MachineNumber, ownName: string): string {
  return machine === THIS_MACHINE ? ownName : `machine:${machine}:${ownName}`;
}

export function machineOfName(name: string): MachineNumber {
  return Number(NAMED_ON_MACHINE.exec(name)?.[1] ?? THIS_MACHINE);
}

export function ownNameOf(name: string): string {
  return name.replace(NAMED_ON_MACHINE, '');
}
