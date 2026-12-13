import type { Clock, TimerHandle } from '../clock';

export class PerSession {
  private readonly maps: Array<Map<number, unknown>> = [];
  private readonly timerMaps: Array<Map<number, TimerHandle>> = [];

  constructor(private readonly clock: Clock) {}

  map<V>(): Map<number, V> {
    const map = new Map<number, V>();
    this.maps.push(map);
    return map;
  }

  timers(): Map<number, TimerHandle> {
    const map = this.map<TimerHandle>();
    this.timerMaps.push(map);
    return map;
  }

  forget(id: number): void {
    for (const timers of this.timerMaps) {
      const handle = timers.get(id);
      if (handle !== undefined) this.clock.clearTimeout(handle);
    }
    for (const map of this.maps) map.delete(id);
  }
}
