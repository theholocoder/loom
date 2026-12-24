import type { Branches, ExistingBranch, ExistingWorktree, ModelChoice, PrimaryAgent } from '../shared/api';
import { effortsOf } from './ModelPicker';
import type { Loaded } from './SearchPicker';

export type ExistingPick = { worktree: ExistingWorktree } | { branch: ExistingBranch };

export interface BranchPicks {
  base?: ExistingBranch;
  existing?: ExistingPick;
}

export interface AgentPicks {
  model?: string;
  effort?: string;
  primaryAgent?: { agent: string | undefined; id: string };
}

type Carried<P> = { kept: P; checking: boolean };

export function branchPicksThere({ base, existing }: BranchPicks, listed: Loaded<Branches>): Carried<BranchPicks> {
  const bases = listed && 'value' in listed ? listed.value.bases : [];
  const hasBase = bases.some(({ name, remote }) => name === base?.name && remote === base.remote);
  return { kept: { base: hasBase ? base : undefined, existing: sameBranchThere(existing, listed) }, checking: !listed && base !== undefined };
}

export function agentPicksThere({ model, effort, primaryAgent }: AgentPicks, there: { agent?: string; defaultModel?: string; models: Loaded<ModelChoice[]>; primaryAgents: Loaded<PrimaryAgent[]> }): Carried<AgentPicks> {
  const { agent, models, primaryAgents } = there;
  const hasModel = model === undefined || holds(models, ({ id }) => id === model);
  const hasEffort = hasModel && effort !== undefined && effortsOf(models, model ?? there.defaultModel).includes(effort);
  const samePrimaryAgent = primaryAgent?.agent === agent ? primaryAgent : undefined;
  const hasPrimaryAgent = holds(primaryAgents, ({ id }) => id === samePrimaryAgent?.id);
  return {
    kept: { model: hasModel ? model : undefined, effort: hasEffort ? effort : undefined, primaryAgent: hasPrimaryAgent ? samePrimaryAgent : undefined },
    checking: (!models && (model !== undefined || effort !== undefined)) || (!primaryAgents && samePrimaryAgent !== undefined),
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

function holds<T>(listed: Loaded<T[]>, wanted: (item: T) => boolean): boolean {
  return !!listed && 'value' in listed && listed.value.some(wanted);
}
