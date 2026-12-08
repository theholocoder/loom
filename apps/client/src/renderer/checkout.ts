// What an agent offers in a Project's checkout, as main lists it (asking the
// agent once per checkout, and its commands and skills again on `/`): its
// models, its primary agents, and its commands and skills.
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { AgentCommand, LoomApi, ModelChoice, PrimaryAgent, Session } from '../shared/api';
import { useApi } from './api';
import type { Loaded } from './SearchPicker';

type AskCheckout<T> = (api: LoomApi, params: { id: number; agent?: string }) => Promise<T[]>;

const askModels: AskCheckout<ModelChoice> = (api, params) => api.invoke('projects.models', params);
const askPrimaryAgents: AskCheckout<PrimaryAgent> = (api, params) => api.invoke('projects.primaryAgents', params);

/**
 * What `agent` offers in the Project's checkout, asked again on `refresh`
 * after a failure or when it listed none; nothing while `projectId` is
 * undefined.
 */
function useCheckoutListing<T>(ask: AskCheckout<T>, projectId: number | undefined, agent: string | undefined): { listed: Loaded<T[]>; refresh: () => void } {
  const api = useApi();
  const [generation, setGeneration] = useState(0);
  const [answer, setAnswer] = useState<{ projectId: number; agent?: string; result: NonNullable<Loaded<T[]>> }>();
  useEffect(() => {
    if (projectId === undefined) return;
    let current = true;
    ask(api, { id: projectId, ...(agent !== undefined && { agent }) })
      .then((value) => current && setAnswer({ projectId, agent, result: { value } }))
      .catch((e: unknown) => current && setAnswer({ projectId, agent, result: { error: (e as Error).message } }));
    return () => {
      current = false;
    };
  }, [api, ask, projectId, agent, generation]);
  const listed = answer && answer.projectId === projectId && answer.agent === agent ? answer.result : undefined;
  // Listed, they stay so until the agent is checked again; only a failure, or none listed (the agent may not have loaded them yet), is worth asking again.
  const askAgain = !!listed && ('error' in listed || listed.value.length === 0);
  const refresh = useCallback(() => askAgain && setGeneration((n) => n + 1), [askAgain]);
  return { listed, refresh };
}

export function useCheckoutModels(projectId: number | undefined, agent?: string): { listed: Loaded<ModelChoice[]>; refresh: () => void } {
  return useCheckoutListing(askModels, projectId, agent);
}

const NO_PRIMARY_AGENTS: PrimaryAgent[] = [];

export function useCheckoutPrimaryAgents(projectId: number | undefined, agent?: string): { offered: PrimaryAgent[]; refresh: () => void } {
  const { listed, refresh } = useCheckoutListing(askPrimaryAgents, projectId, agent);
  return { offered: listed && 'value' in listed ? listed.value : NO_PRIMARY_AGENTS, refresh };
}

export function useSessionPrimaryAgents({ agent, agentConfig }: Pick<Session, 'agent' | 'agentConfig'>, projectId: number | undefined): { offered: PrimaryAgent[]; refresh: () => void } {
  const checkout = useCheckoutPrimaryAgents(agentConfig ? undefined : projectId, agent);
  return agentConfig ? { offered: agentConfig.primaryAgents ?? NO_PRIMARY_AGENTS, refresh: checkout.refresh } : checkout;
}

export function primaryAgentOf({ agentConfig, primaryAgent, primaryAgentFixed }: Pick<Session, 'agentConfig' | 'primaryAgent' | 'primaryAgentFixed'>): string | undefined {
  return primaryAgentFixed && agentConfig ? agentConfig.primaryAgent : (primaryAgent ?? agentConfig?.primaryAgent);
}

/**
 * The models a Session's agent offers, as it last said; until it has (it
 * hasn't run since the Client started), those of its Project's checkout,
 * asked again on `refresh` after a failure.
 */
export function useSessionModels(session: Pick<Session, 'agent' | 'agentConfig'>, projectId: number | undefined): { listed: Loaded<ModelChoice[]>; refresh: () => void } {
  const { agentConfig } = session;
  const checkout = useCheckoutModels(agentConfig ? undefined : projectId, session.agent);
  const offered = agentConfig?.models;
  const listed = useMemo(() => (offered ? { value: offered } : checkout.listed), [offered, checkout.listed]);
  return { listed, refresh: checkout.refresh };
}

/** No skills or commands, the same each time. */
const NO_COMMANDS: AgentCommand[] = [];

/**
 * The skills and commands `/` offers: `agent`'s in the Project's checkout,
 * with `announced`, the commands a Session's agent announced, in place of the
 * checkout's commands when given; each name once, a command before a skill of
 * the same name, as the agent runs it. None while they aren't listed, or when
 * they can't be. `refresh` asks the agent for them again, as the user may
 * have added a skill since; what was listed stays until it answers, and if it
 * can't.
 */
export function useAgentCommands(projectId: number | undefined, announced?: AgentCommand[], agent?: string): { commands: AgentCommand[]; refresh: () => void } {
  const api = useApi();
  const [listed, setListed] = useState<{ projectId: number; agent?: string; commands: AgentCommand[] }>();
  /** How many times the commands were asked for again, and of which Project and agent: another's are asked as main keeps them. */
  const [refreshed, setRefreshed] = useState<{ projectId: number | undefined; agent?: string; times: number }>({ projectId, agent, times: 0 });
  const times = refreshed.projectId === projectId && refreshed.agent === agent ? refreshed.times : 0;
  useEffect(() => {
    if (projectId === undefined) return;
    let current = true;
    api
      .invoke('projects.commands', { id: projectId, ...(agent !== undefined && { agent }), ...(times && { fresh: true }) })
      .then((commands) => current && setListed({ projectId, agent, commands }))
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [api, projectId, agent, times]);
  const checkout = listed && listed.projectId === projectId && listed.agent === agent ? listed.commands : NO_COMMANDS;
  const commands = useMemo(() => {
    const all = announced ? [...announced, ...checkout.filter((c) => c.kind === 'skill')] : checkout;
    const names = new Set<string>();
    return all.filter(({ name }) => !names.has(name) && !!names.add(name));
  }, [announced, checkout]);
  const refresh = useCallback(() => setRefreshed((was) => ({ projectId, agent, times: was.projectId === projectId && was.agent === agent ? was.times + 1 : 1 })), [projectId, agent]);
  return { commands, refresh };
}
