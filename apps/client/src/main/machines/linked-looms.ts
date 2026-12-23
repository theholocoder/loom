import type { LoomApi } from '../../shared/api';
import type { LinkedMachine } from '../../shared/machines';
import type { MachineNumber } from '../../shared/machine-ids';

export interface LinkedLoom {
  readonly machine: LinkedMachine;
  readonly features: ReadonlySet<string>;
  readonly api: LoomApi;
}

export interface LinkedLooms {
  get(machine: MachineNumber): LinkedLoom | undefined;
  subscribe(listener: (looms: readonly LinkedLoom[]) => void): () => void;
}
