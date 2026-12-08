import { useTopic } from './api';
import type { SelectOption } from './Popover';

export const FIRST_READY = '';

export function useAgentOptions(environmentId: string | undefined, picked: string | undefined): SelectOption<string>[] {
  const environments = useTopic('environments') ?? [];
  const off = useTopic('settings')?.agentsOff ?? [];
  const reported = environments.filter((e) => environmentId === undefined || e.id === environmentId).flatMap((e) => (e.agents ?? []).map((a) => a.name)).filter((name) => !off.includes(name));
  const names = [...new Set(picked === undefined ? reported : [picked, ...reported])];
  return [...(picked === undefined ? [{ value: FIRST_READY, label: 'The first agent found ready' }] : []), ...names.map((name) => ({ value: name, label: off.includes(name) ? `${name} (off)` : name }))];
}
