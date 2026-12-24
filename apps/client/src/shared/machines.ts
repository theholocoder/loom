import type { MachineNumber } from './machine-ids';

export const CLONE_FEATURE = 'clone';
export const UPDATE_FEATURE = 'update';

export type OfflineReason = 'refused' | 'other-machine';

export type LinkState =
  | { state: 'connected' }
  | { state: 'connecting' }
  | { state: 'offline'; since?: number; reason?: OfflineReason }
  | { state: 'incompatible'; update: 'this' | 'other' };

export type CannotUpdate = 'development' | 'package' | 'macos';

export type UpdateState = { state: 'none' } | { state: 'checking' } | { state: 'ready'; version: string } | { state: 'restarting' } | { state: 'off'; cannot: CannotUpdate };

export type MachineUpdate = UpdateState & { working: number; problem?: string };

export interface LinkedMachine {
  number: MachineNumber;
  name: string;
  address: string | null;
  link: LinkState | null;
  version?: string;
  reachesThis: boolean;
  update?: MachineUpdate;
  features?: string[];
  lacksSome?: true;
  notSeenYet?: true;
}

export function updateNeeded(update: Extract<LinkState, { state: 'incompatible' }>['update'], name: string): string {
  return update === 'this' ? `Update Loom on this machine to use ${name}.` : `Update Loom on ${name} to use it from here.`;
}

export type CodeEnd = 'used' | 'expired' | 'tries';

export interface MachineAccess {
  on: boolean;
  name: string;
  port: number;
  addresses: string[];
  code: { code: string; expiresAt: number } | null;
  codeEnded?: CodeEnd;
  problem?: string;
}

export interface Machines {
  access: MachineAccess;
  linked: LinkedMachine[];
}

export interface LinkMachineParams {
  address: string;
  code: string;
  reachesThis: boolean;
}

export interface MachineInView {
  number: MachineNumber;
  name: string;
  reconnecting: boolean;
}
