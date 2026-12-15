import type { SessionSetup, SetupStep, SetupStepKind } from '../../shared/api';
import type { WorktreeProgress } from './working-copies';

export const SETTING_UP = 'This Session is still being set up.';

export const SETUP_FAILED = "This Session couldn't be set up: go back to the form, or discard it.";

export const NO_WORKTREE_YET = '';

export function firstSetup(worktree: { branch?: string; fetches: boolean; namesBranch: boolean } | undefined): SessionSetup {
  const steps: SetupStep[] = [];
  if (worktree?.namesBranch) steps.push({ kind: 'name', state: 'running' });
  if (worktree?.fetches) steps.push({ kind: 'fetch', state: steps.length ? 'waiting' : 'running' });
  if (worktree) steps.push({ kind: 'worktree', state: steps.length ? 'waiting' : 'running', ...(worktree.branch !== undefined && { branch: worktree.branch }) });
  steps.push({ kind: 'agent', state: steps.length ? 'waiting' : 'running' });
  return { steps };
}

export function progressed(setup: SessionSetup, event: WorktreeProgress): SessionSetup {
  if ('creating' in event) return reached(setup, 'worktree', { branch: event.creating });
  const { fetched } = event;
  if (fetched.state === 'none') return reached({ steps: setup.steps.filter((step) => step.kind !== 'fetch') }, 'worktree');
  const steps = fetched.state === 'failed' ? setup.steps.map((step) => (step.kind === 'fetch' ? { ...step, unfetched: fetched.error } : step)) : setup.steps;
  return reached({ steps }, 'worktree');
}

export function named(setup: SessionSetup, branch: string): SessionSetup {
  const next = setup.steps.find((step) => step.kind !== 'name')!.kind;
  return reached({ steps: setup.steps.map((step) => (step.kind === 'worktree' ? { ...step, branch } : step)) }, next);
}

export function startingAgent(setup: SessionSetup): SessionSetup {
  return reached(setup, 'agent');
}

export function failedSetup(setup: SessionSetup, error: string): SessionSetup {
  return {
    steps: setup.steps.map((step) => {
      if (step.kind === 'worktree') return { ...step, state: 'failed', error };
      return step.kind === 'fetch' && step.state === 'running' ? { ...step, state: 'waiting' } : step;
    }),
  };
}

function reached(setup: SessionSetup, kind: SetupStepKind, change: Partial<SetupStep> = {}): SessionSetup {
  const at = setup.steps.findIndex((step) => step.kind === kind);
  return {
    steps: setup.steps.map((step, index) => {
      if (index === at) return { ...step, ...change, state: 'running' };
      return index < at && step.state !== 'failed' ? { ...step, state: 'done' } : step;
    }),
  };
}
