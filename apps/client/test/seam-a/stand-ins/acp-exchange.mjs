import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

export function released(scriptPath, name) {
  const file = join(dirname(scriptPath), `release-${name}`);
  return new Promise((resolve) => {
    const check = () => (existsSync(file) ? resolve() : setTimeout(check, 20));
    check();
  });
}

export function asker(send) {
  let nextRequestId = 1000;
  const responses = new Map();
  const ask = (method, params) =>
    new Promise((resolve) => {
      const id = nextRequestId++;
      responses.set(id, resolve);
      send({ id, method, params });
    });
  return { ask, responses };
}
