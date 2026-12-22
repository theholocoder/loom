import { modelKey, type ModelPrice, type TokenCounts } from './api';

export const PRICES_CHECKED = '2026-12-01';

const anthropic = (input: number, output: number, cacheRead: number): ModelPrice => ({ input, output, cacheRead, cacheWrite: input * 1.25 });
const cachedOnRead = (input: number, output: number, cacheRead: number): ModelPrice => ({ input, output, cacheRead, cacheWrite: 0 });

const BUILT_IN: Readonly<Record<string, ModelPrice>> = {
  'claude-fable-5-2': anthropic(8, 40, 0.2),
  'claude-fable-5-1': anthropic(10, 50, 0.25),
  'claude-fable-5': anthropic(10, 50, 1),
  'claude-opus-5-6': anthropic(4, 20, 0.2),
  'claude-opus-5-5': anthropic(4, 20, 0.2),
  'claude-opus-5': anthropic(5, 25, 0.5),
  'claude-opus-4-8': anthropic(5, 25, 0.5),
  'claude-opus-4-7': anthropic(5, 25, 0.5),
  'claude-opus-4-6': anthropic(5, 25, 0.5),
  'claude-opus-4-5': anthropic(5, 25, 0.5),
  'claude-sonnet-5-6': anthropic(2, 10, 0.1),
  'claude-sonnet-5-5': anthropic(2, 10, 0.1),
  'claude-sonnet-5': anthropic(2, 10, 0.2),
  'claude-sonnet-4-6': anthropic(3, 15, 0.3),
  'claude-sonnet-4-5': anthropic(3, 15, 0.3),
  'claude-haiku-5-5': anthropic(0.1, 0.5, 0.01),
  'claude-haiku-4-5': anthropic(1, 5, 0.1),
  'gpt-6.2-astra': cachedOnRead(8, 40, 0.4),
  'gpt-6.2-sol': cachedOnRead(2, 10, 0.1),
  'gpt-6.1-sol': cachedOnRead(2, 10, 0.1),
  'gpt-6.1-terra': cachedOnRead(1, 5, 0.05),
  'gpt-6-astra': cachedOnRead(10, 50, 1),
  'gpt-6-sol': cachedOnRead(2, 10, 0.2),
  'gpt-6-luna': cachedOnRead(0.1, 0.5, 0.01),
  'gemini-4-carbon': cachedOnRead(4, 20, 0.2),
  'gemini-4-argon': cachedOnRead(4, 20, 0.2),
  'gemini-4-neon': cachedOnRead(3, 15, 0.15),
  'gemini-4-hydrogen': cachedOnRead(1.5, 7.5, 0.075),
};

export function builtInPrice(model: string): ModelPrice | undefined {
  return BUILT_IN[modelKey(model)];
}

export function priceOf(model: string, own: Readonly<Record<string, ModelPrice>>): ModelPrice | undefined {
  return own[modelKey(model)] ?? builtInPrice(model);
}

export function costOf(tokens: TokenCounts, price: ModelPrice): number {
  return (tokens.input * price.input + (tokens.output + tokens.reasoning) * price.output + tokens.cacheRead * price.cacheRead + tokens.cacheWrite * price.cacheWrite) / 1e6;
}
