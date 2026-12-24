import type { LoomApi } from '../../shared/api';
import type { LinkedMachine } from '../../shared/machines';

export interface LinkedLoom {
  readonly machine: LinkedMachine;
  readonly features: ReadonlySet<string>;
  readonly api: LoomApi;
}

export interface LinkedLooms {
  subscribe(listener: (looms: readonly LinkedLoom[]) => void): () => void;
}
