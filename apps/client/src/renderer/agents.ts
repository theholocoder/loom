import type { EnvironmentStatus, Project } from '../shared/api';
import { machineOfName, THIS_MACHINE } from '../shared/machine-ids';
import { useTopic } from './api';
import type { SelectOption } from './Popover';

export const FIRST_READY = '';

const NONE_OFF: readonly string[] = [];

export function useAgentsOff(environmentId: string | undefined): readonly string[] {
  const off = useTopic('settings')?.agentsOff ?? NONE_OFF;
  return environmentId === undefined || machineOfName(environmentId) === THIS_MACHINE ? off : NONE_OFF;
}

export function useAgentOptions(environmentId: string | undefined, picked: string | undefined): SelectOption<string>[] {
  const environments = useTopic('environments') ?? [];
  const offers = (id: string) => (environmentId === undefined ? machineOfName(id) === THIS_MACHINE : id === environmentId);
  const off = useAgentsOff(environmentId);
  const reported = environments.filter((e) => offers(e.id)).flatMap((e) => (e.agents ?? []).map((a) => a.name)).filter((name) => !off.includes(name));
  const names = [...new Set(picked === undefined ? reported : [picked, ...reported])];
  return [...(picked === undefined ? [{ value: FIRST_READY, label: 'The first agent found ready' }] : []), ...names.map((name) => ({ value: name, label: off.includes(name) ? `${name} (off)` : name }))];
}

export function readyAgentsOf(environments: readonly EnvironmentStatus[] | undefined, project: Project | undefined, agentsOff: readonly string[]): string[] {
  const agents = environments?.find((e) => e.id === project?.checkout.environmentId)?.agents ?? [];
  return agents.filter((a) => a.state === 'ready' && !agentsOff.includes(a.name)).map((a) => a.name);
}

export function agentAmong(ready: string[], picked: string | undefined, defaultAgent: string | undefined): string | undefined {
  if (picked !== undefined && ready.includes(picked)) return picked;
  if (defaultAgent !== undefined && (ready.length === 0 || ready.includes(defaultAgent))) return defaultAgent;
  return ready[0];
}
