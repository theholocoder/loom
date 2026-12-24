import type { LinkedLoom, LinkedLooms } from '../../src/main/machines/linked-looms';
import { Topic } from '../../src/main/topic';
import type { LoomApi } from '../../src/shared/api';
import type { LinkState } from '../../src/shared/machines';

export class InProcessLinks implements LinkedLooms {
  private readonly looms = new Topic<readonly LinkedLoom[]>([]);

  link(number: number, name: string, api: LoomApi, link: LinkState | null = { state: 'connected' }): void {
    const loom = { machine: { number, name, address: '192.168.1.20', link, reachesThis: false }, features: new Set<string>(), api: this.whileConnected(number, api) };
    this.looms.set([...this.looms.value.filter((known) => known.machine.number !== number), loom]);
  }

  setLink(number: number, link: LinkState | null): void {
    this.looms.set(this.looms.value.map((loom) => (loom.machine.number === number ? { ...loom, machine: { ...loom.machine, link } } : loom)));
  }

  remove(number: number): void {
    this.looms.set(this.looms.value.filter((loom) => loom.machine.number !== number));
  }

  get(number: number): LinkedLoom | undefined {
    return this.looms.value.find((loom) => loom.machine.number === number);
  }

  subscribe(listener: (looms: readonly LinkedLoom[]) => void): () => void {
    return this.looms.subscribe(listener);
  }

  private whileConnected(number: number, api: LoomApi): LoomApi {
    const check = () => {
      if (this.get(number)?.machine.link?.state !== 'connected') throw new Error(`machine ${number} was used while it isn't connected`);
    };
    return {
      invoke: async (...args) => {
        check();
        return api.invoke(...args);
      },
      subscribe: (...args) => {
        check();
        return api.subscribe(...args);
      },
    };
  }
}
