import { agentWarning } from '../../shared/agent-warnings';
import { UserError } from '../../shared/errors';
import type { AgentEnvironment } from '../agents/adapter';

const PATH_CHECK_MS = 10_000;

export interface RecoveringEnvironment extends Pick<AgentEnvironment, 'label' | 'bridge' | 'agentStatus'> {
  request<T>(method: string, timeoutMs: number, params?: unknown): Promise<T>;
  reloadAgents(): Promise<void>;
}

export async function launchRecovering<T>(environment: RecoveringEnvironment, agent: string, launch: () => Promise<T>): Promise<{ launched: T; recovered: boolean }> {
  const lookedAgain = (await gone(environment, agent)) && (await lookAgain(environment, agent));
  try {
    return { launched: await launch(), recovered: lookedAgain };
  } catch (error) {
    if (lookedAgain || error instanceof UserError || !(await lookAgain(environment, agent))) throw error;
    return { launched: await launch(), recovered: true };
  }
}

async function gone(environment: RecoveringEnvironment, agent: string): Promise<boolean> {
  const path = environment.agentStatus?.(agent)?.path;
  if (!path) return false;
  const found = await environment.request<{ exists: boolean }>('files.exists', PATH_CHECK_MS, { path }).catch(() => undefined);
  return found?.exists === false;
}

async function lookAgain(environment: RecoveringEnvironment, agent: string): Promise<boolean> {
  try {
    await environment.reloadAgents();
  } catch {
    return false;
  }
  const status = environment.agentStatus?.(agent);
  if (status && status.state !== 'ready') throw new UserError(agentWarning(status, environment.bridge?.()?.os) ?? `${agent} isn't ready in ${environment.label}.`);
  return true;
}
