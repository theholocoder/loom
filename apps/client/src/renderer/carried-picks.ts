import type { Branches, ExistingBranch, ExistingWorktree, ModelChoice, PrimaryAgent } from '../shared/api';
import { effortTaken } from './ModelPicker';
import type { Loaded } from './SearchPicker';

export type ExistingPick = { worktree: ExistingWorktree } | { branch: ExistingBranch };

export interface BranchPicks {
  base?: ExistingBranch;
  existing?: ExistingPick;
}

export interface AgentPicks {
  model?: string;
  effort?: string;
  modelAgent?: string;
  primaryAgent?: { agent: string | undefined; id: string };
}

export interface CarriedPicks {
  to: number;
  withExisting: boolean;
}

export const carriedTo = (projectId: number): CarriedPicks => ({ to: projectId, withExisting: true });

type Carried<P> = { kept: P; checking: boolean };

export function branchPicksThere({ base, existing }: BranchPicks, listed: Loaded<Branches>): Carried<BranchPicks> {
  const lacksBase = !!listed && 'value' in listed && !listed.value.bases.some(({ name, remote }) => name === base?.name && remote === base.remote);
  return { kept: { base: lacksBase ? undefined : base, existing: sameBranchThere(existing, listed) }, checking: !listed && base !== undefined };
}

export function agentPicksThere({ model, effort, modelAgent, primaryAgent }: AgentPicks, there: { agent?: string; defaultModel?: string; models: Loaded<ModelChoice[]>; primaryAgents: Loaded<PrimaryAgent[]> }): Carried<AgentPicks> {
  const { agent, models, primaryAgents } = there;
  const otherAgent = modelAgent !== undefined && modelAgent !== agent;
  const lacksModel = otherAgent || (model !== undefined && lacks(models, ({ id }) => id === model));
  const keptEffort = lacksModel ? undefined : effortTaken(models, model ?? there.defaultModel, effort);
  const samePrimaryAgent = primaryAgent?.agent === agent ? primaryAgent : undefined;
  const lacksPrimaryAgent = lacks(primaryAgents, ({ id }) => id === samePrimaryAgent?.id);
  return {
    kept: { model: lacksModel ? undefined : model, effort: keptEffort, primaryAgent: lacksPrimaryAgent ? undefined : samePrimaryAgent },
    checking: (!models && !otherAgent && (model !== undefined || effort !== undefined)) || (!primaryAgents && samePrimaryAgent !== undefined),
  };
}

function sameBranchThere(pick: ExistingPick | undefined, listed: Loaded<Branches>): ExistingPick | undefined {
  const name = pick && ('worktree' in pick ? pick.worktree.branch : pick.branch.name);
  if (name === undefined || (listed && 'error' in listed)) return undefined;
  if (!listed) return { branch: { name, remote: true } };
  const { bases, existing, worktrees, checkoutBranch } = listed.value;
  const remote = bases.some((base) => base.remote && base.name === name);
  const known = remote || [checkoutBranch, ...worktrees.map(({ branch }) => branch), ...existing.map((branch) => branch.name)].includes(name);
  return known ? { branch: { name, remote } } : undefined;
}

function lacks<T>(listed: Loaded<T[]>, wanted: (item: T) => boolean): boolean {
  return !!listed && 'value' in listed && !listed.value.some(wanted);
}
