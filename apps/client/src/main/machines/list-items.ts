import type { Topics } from '../../shared/api';
import type { ListTopic } from './routes';

type RequiredKey<T> = { [K in keyof T]-?: object extends Pick<T, K> ? never : K }[keyof T];

type Shape<T> = { [K in RequiredKey<T>]: T[K] extends string ? 'string' : T[K] extends number ? 'number' : T[K] extends boolean ? 'boolean' : Shape<T[K]> };

interface AnyShape {
  [field: string]: 'string' | 'number' | 'boolean' | AnyShape;
}

const ITEMS: { [T in ListTopic]: Shape<Topics[T][number]> } = {
  environments: { id: 'string', label: 'string', state: 'string' },
  projects: { id: 'number', name: 'string', color: 'string', branchPrefix: 'string', checkout: { environmentId: 'string', path: 'string' }, forge: { state: 'string', checking: 'boolean' } },
  removedProjects: { id: 'number', name: 'string', color: 'string' },
  sessions: { id: 'number', projectId: 'number', title: 'string', workingCopy: { kind: 'string', path: 'string' }, agent: 'string', status: 'string', unread: 'boolean', createdAt: 'number', updatedAt: 'number' },
  subscriptionLimits: { agent: 'string', environmentId: 'string' },
};

export function checkList(topic: ListTopic, list: unknown): void {
  if (!Array.isArray(list) || !list.every((item) => fits(item, ITEMS[topic]))) throw new Error(`a linked machine sent "${topic}" in a shape Loom can't use`);
}

function fits(value: unknown, shape: AnyShape): boolean {
  if (typeof value !== 'object' || value === null) return false;
  return Object.entries(shape).every(([field, wanted]) => {
    const found = (value as Record<string, unknown>)[field];
    return typeof wanted === 'string' ? typeof found === wanted : fits(found, wanted);
  });
}
