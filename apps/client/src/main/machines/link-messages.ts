import { isPort } from '../../shared/machine-address';
import { CLONE_FEATURE, UPDATE_FEATURE, type MachineUpdate, type UpdateState } from '../../shared/machines';
import { machineName } from '../../shared/machine-names';

export interface Protocol {
  version: number;
  oldest: number;
}

export const LINK_PROTOCOL: Protocol = { version: 1, oldest: 1 };

export const LINK_FEATURES: readonly string[] = [CLONE_FEATURE, UPDATE_FEATURE];

export interface Hello {
  protocol: Protocol;
  app: string;
  features: string[];
  name: string;
  run: string;
}

export type Refusal = 'not-linked' | 'code';

export interface Answer {
  result?: unknown;
  error?: string;
  expected?: boolean;
  unknown?: boolean;
}

interface LinkingMessages {
  link: { nonce: string };
  proof: { proof: string };
  accept: { hello: Hello; port?: number };
}

interface LinkingAnswers {
  challenge: { nonce: string };
  proven: { proof: string; hello: Hello };
  linked: {};
  refused: { reason: Refusal };
}

interface LinkedMessages extends LinkingMessages {
  hello: { hello: Hello };
  command: { id: string; command: string; params?: object };
  got: { id: string };
  subscribe: { id: number; topic: string; params?: object };
  unsubscribe: { id: number };
  install: { id: string; working: number };
  ping: {};
}

interface OwnerMessages extends LinkingAnswers {
  hello: { hello: Hello };
  answer: { id: string; answer: Answer };
  value: { id: number; value?: unknown };
  ended: { id: number; unknown?: boolean };
  update: { update: MachineUpdate };
  installing: { id: string; refused?: string };
  ping: {};
}

type MessageOf<M> = { [T in keyof M]: { type: T } & M[T] }[keyof M];

export type LinkedMessage = MessageOf<LinkedMessages>;
export type CallMessage = Extract<LinkedMessage, { type: 'command' }>;
export type OwnerMessage = MessageOf<OwnerMessages>;

type Read<T> = (value: unknown) => T | undefined;
type Shapes<M> = { [T in keyof M]: { [F in keyof M[T]]-?: undefined extends M[T][F] ? { optional: Read<NonNullable<M[T][F]>> } | { any: true } : Read<M[T][F]> } };

const text =
  (pattern: RegExp): Read<string> =>
  (value) =>
    typeof value === 'string' && pattern.test(value) ? value : undefined;
const uuid = text(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
const digest = text(/^[0-9a-f]{64}$/);
const name = text(/^[\w.]{1,100}$/);
const count: Read<number> = (value) => (Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : undefined);
const port: Read<number> = (value) => (isPort(value) ? value : undefined);
const flag: Read<boolean> = (value) => value === true;
const plainObject: Read<object> = (value) => (typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Uint8Array) ? value : undefined);
const refusal: Read<Refusal> = (value) => (value === 'code' ? 'code' : typeof value === 'string' ? 'not-linked' : undefined);

const hello: Read<Hello> = (value) => {
  const given = plainObject(value) as Record<string, unknown> | undefined;
  const protocol = plainObject(given?.protocol) as Record<string, unknown> | undefined;
  const version = count(protocol?.version);
  const oldest = count(protocol?.oldest);
  const app = text(/^[\w.+-]{1,50}$/)(given?.app);
  const run = uuid(given?.run);
  const called = typeof given?.name === 'string' ? machineName(given.name) : '';
  if (version === undefined || oldest === undefined || !app || !run || !called) return undefined;
  const features = Array.isArray(given?.features) ? given.features.slice(0, 200).filter((feature): feature is string => typeof feature === 'string' && feature.length <= 100) : [];
  return { protocol: { version, oldest }, app, run, name: called, features };
};

const answer: Read<Answer> = (value) => {
  const given = plainObject(value) as Record<string, unknown> | undefined;
  if (!given) return undefined;
  if (given.error === undefined) return { result: given.result };
  return typeof given.error === 'string' ? { error: given.error, expected: given.expected === true, ...(given.unknown === true && { unknown: true }) } : undefined;
};

const shortText: Read<string> = (value) => (typeof value === 'string' ? value.slice(0, 500) : undefined);

function updateState({ state, version, cannot }: Record<string, unknown>): UpdateState {
  switch (state) {
    case 'ready':
      return { state, version: shortText(version) ?? '' };
    case 'off':
      return { state, cannot: cannot === 'development' || cannot === 'macos' ? cannot : 'package' };
    case 'checking':
    case 'restarting':
      return { state };
    default:
      return { state: 'none' };
  }
}

const update: Read<MachineUpdate> = (value) => {
  const given = plainObject(value) as Record<string, unknown> | undefined;
  if (!given) return undefined;
  const problem = shortText(given.problem);
  return { ...updateState(given), working: count(given.working) ?? 0, ...(problem !== undefined && { problem }) };
};

const LINKED_SHAPES: Shapes<LinkedMessages> = {
  hello: { hello },
  link: { nonce: digest },
  proof: { proof: digest },
  accept: { hello, port: { optional: port } },
  command: { id: uuid, command: name, params: { optional: plainObject } },
  got: { id: uuid },
  subscribe: { id: count, topic: name, params: { optional: plainObject } },
  unsubscribe: { id: count },
  install: { id: uuid, working: count },
  ping: {},
};

const OWNER_SHAPES: Shapes<OwnerMessages> = {
  hello: { hello },
  challenge: { nonce: digest },
  proven: { proof: digest, hello },
  linked: {},
  refused: { reason: refusal },
  answer: { id: uuid, answer },
  value: { id: count, value: { any: true } },
  ended: { id: count, unknown: { optional: flag } },
  update: { update },
  installing: { id: uuid, refused: { optional: shortText } },
  ping: {},
};

function reader<M>(shapes: Shapes<M>): (value: unknown) => MessageOf<M> | 'unknown' {
  return (value) => {
    const given = plainObject(value) as Record<string, unknown> | undefined;
    if (typeof given?.type !== 'string') throw new Error('a message has no type');
    if (!Object.hasOwn(shapes, given.type)) return 'unknown';
    const message: Record<string, unknown> = { type: given.type };
    for (const [field, shape] of Object.entries(shapes[given.type as keyof M]) as [string, Read<unknown> | { optional: Read<unknown> } | { any: true }][]) {
      const found = Object.hasOwn(given, field) ? given[field] : undefined;
      if (typeof shape === 'object' && ('any' in shape || found === undefined || found === null)) {
        if (found !== undefined) message[field] = found;
        continue;
      }
      const read = (typeof shape === 'object' ? shape.optional : shape)(found);
      if (read === undefined) throw new Error(`a "${given.type}" message has the wrong "${field}"`);
      message[field] = read;
    }
    return message as MessageOf<M>;
  };
}

export const readLinkedMessage = reader<LinkedMessages>(LINKED_SHAPES);
export const readOwnerMessage = reader<OwnerMessages>(OWNER_SHAPES);

export function loomToUpdate(own: Protocol, other: Protocol): 'this' | 'other' | undefined {
  if (own.version < other.oldest) return 'this';
  if (other.version < own.oldest) return 'other';
  return undefined;
}
