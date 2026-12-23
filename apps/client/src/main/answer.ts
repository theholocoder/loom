import type { CommandName, LoomApi } from '../shared/api';
import { isExpected } from '../shared/errors';
import type { CommandAnswer } from '../shared/ipc-channels';

export async function answer(api: LoomApi, command: CommandName, params: unknown): Promise<CommandAnswer> {
  try {
    return { result: await (api.invoke as (command: CommandName, params?: unknown) => Promise<unknown>)(command, params) };
  } catch (error) {
    if (!isExpected(error)) console.error(`${command} failed:`, error);
    return failure(error);
  }
}

export function failure(error: unknown): { error: string; expected?: true } {
  return { error: error instanceof Error ? error.message : String(error), ...(isExpected(error) && { expected: true }) };
}
