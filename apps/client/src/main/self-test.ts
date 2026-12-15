import type { DatabaseStatus, EnvironmentStatus, LoomApi } from '../shared/api';

export async function selfTest(api: LoomApi): Promise<string> {
  const database = await currentDatabase(api);
  if (database.state !== 'ok') throw new Error(`the database ${database.path} is damaged: ${database.problem}`);
  const environments = await new Promise<EnvironmentStatus[]>((resolve, reject) => {
    let stop: (() => void) | undefined;
    let done = false;
    const settle = (fn: () => void) => {
      if (done) return;
      done = true;
      fn();
      queueMicrotask(() => stop?.());
    };
    stop = api.subscribe('environments', (list) => {
      const broken = list.find((e) => e.state === 'failed' || e.state === 'disconnected');
      if (broken) settle(() => reject(new Error(`${broken.label} is ${broken.state}: ${broken.error ?? 'no reason given'}`)));
      else if (list.length && list.every((e) => e.state === 'connected')) settle(() => resolve(list));
    });
    if (done) stop();
  });
  return `database ok; ${environments.map((e) => `${e.label} connected to loom-bridge ${e.bridge?.version ?? '?'}`).join('; ')}`;
}

function currentDatabase(api: LoomApi): Promise<DatabaseStatus> {
  return new Promise((resolve) => {
    const stop = api.subscribe('database', (value) => {
      queueMicrotask(() => stop());
      resolve(value);
    });
  });
}
