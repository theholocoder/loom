import { helperModelOn, type EnvironmentStatus, type Project } from '../shared/api';
import { useTopic } from './api';
import { environmentIsHere } from './machines';
import type { SelectOption } from './Popover';

export const FIRST_READY = '';

const NONE_OFF: readonly string[] = [];

export function useAgentsOff(environmentId: string | undefined): readonly string[] {
  const off = useTopic('settings')?.agentsOff ?? NONE_OFF;
  const environments = useTopic('environments');
  if (environmentId === undefined || environmentIsHere(environmentId)) return off;
  return environments?.find((e) => e.id === environmentId)?.agentsOff ?? NONE_OFF;
}

export function useSmartNamesOn(environmentId: string | undefined): boolean {
  const settings = useTopic('settings');
  const environments = useTopic('environments');
  if (environmentId !== undefined && !environmentIsHere(environmentId)) return !!environments?.find((e) => e.id === environmentId)?.smartNames;
  return !!settings && helperModelOn(settings.smartNames, (name) => !settings.agentsOff.includes(name));
}

export function useAgentOptions(environmentId: string | undefined, picked: string | undefined): SelectOption<string>[] {
  const environments = useTopic('environments') ?? [];
  const offers = (id: string) => (environmentId === undefined ? environmentIsHere(id) : id === environmentId);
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
