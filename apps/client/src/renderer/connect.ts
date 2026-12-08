import type { LoomApi } from '../shared/api';
import { UserError } from '../shared/errors';

export function connect(preloaded: LoomApi): LoomApi {
  const invoke = (...args: Parameters<LoomApi['invoke']>): Promise<unknown> =>
    preloaded.invoke(...args).catch((alreadyReportedByMain: Error) => {
      throw new UserError(alreadyReportedByMain.message);
    });
  return { ...preloaded, invoke: invoke as LoomApi['invoke'] };
}
