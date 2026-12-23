import type { Point } from '../../shared/browser';

export type Target = { node: number } | Point;

export type PageAction =
  | { kind: 'click'; at: Target; double?: boolean }
  | { kind: 'hover'; at: Target }
  | { kind: 'type'; at?: Target; text: string; replace?: boolean }
  | { kind: 'press'; node?: number; key: string }
  | { kind: 'select'; node: number; option: string }
  | { kind: 'scroll'; at?: Target; by: Point }
  | { kind: 'drag'; from: Target; to: Target };

export type ActionKind = PageAction['kind'];

export class ElementGone extends Error {}

export class NoSuchOption extends Error {
  constructor(readonly options: string[]) {
    super('the list has no such option');
  }
}
