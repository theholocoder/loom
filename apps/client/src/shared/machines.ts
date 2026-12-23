import type { MachineNumber } from './machine-ids';

export type LinkState = { state: 'connected' } | { state: 'connecting' } | { state: 'offline'; since: number } | { state: 'incompatible'; update: 'this' | 'other' };

export interface LinkedMachine {
  number: MachineNumber;
  name: string;
  address: string | null;
  link: LinkState | null;
  version?: string;
  reachesThis: boolean;
}

export interface MachineAccess {
  on: boolean;
  name: string;
  addresses: string[];
  code: { code: string; expiresAt: number } | null;
  problem?: string;
}

export interface Machines {
  access: MachineAccess;
  linked: LinkedMachine[];
}

export interface MachineInView {
  number: MachineNumber;
  name: string;
  reconnecting: boolean;
}
