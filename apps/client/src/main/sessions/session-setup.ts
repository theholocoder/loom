import { setupFailed, type SessionSetup, type SetupStep, type SetupStepKind } from '../../shared/api';
import type { WorktreeProgress } from './working-copies';

export const SETTING_UP = 'This Session is still being set up.';

export const SETUP_FAILED = "This Session couldn't be set up: go back to the form, or discard it.";

export const NO_WORKTREE_YET = '';

export function firstSetup(worktree: { branch?: string; fetches: boolean; namesBranch: boolean; runsScript: boolean } | undefined): SessionSetup {
  const steps: SetupStep[] = [];
  if (worktree?.namesBranch) steps.push({ kind: 'name', state: 'running' });
  if (worktree?.fetches) steps.push({ kind: 'fetch', state: 'running' });
  if (worktree) steps.push({ kind: 'worktree', state: steps.some((step) => step.state === 'running') ? 'waiting' : 'running', ...(worktree.branch !== undefined && { branch: worktree.branch }) });
  if (worktree?.runsScript) steps.push({ kind: 'script', state: 'waiting' });
  steps.push({ kind: 'agent', state: steps.length ? 'waiting' : 'running' });
  return { steps };
}

export function progressed(setup: SessionSetup, event: WorktreeProgress): SessionSetup {
  if (setupFailed(setup)) return setup;
  if ('creating' in event) return reached(setup, 'worktree', { branch: event.creating });
  const { fetched } = event;
  const steps =
    fetched.state === 'none'
      ? setup.steps.filter((step) => step.kind !== 'fetch')
      : setup.steps.map((step) => (step.kind === 'fetch' ? { ...step, state: 'done' as const, ...(fetched.state === 'failed' && { unfetched: fetched.error }) } : step));
  return naming({ steps }) ? { steps } : reached({ steps }, 'worktree');
}

export function named(setup: SessionSetup, branch: string): SessionSetup {
  if (setupFailed(setup)) return setup;
  const steps = setup.steps.map((step) => {
    if (step.kind === 'name') return { ...step, state: 'done' as const };
    return step.kind === 'worktree' ? { ...step, branch } : step;
  });
  return steps.some((step) => step.kind === 'fetch' && step.state === 'running') ? { steps } : reached({ steps }, 'worktree');
}

function naming(setup: SessionSetup): boolean {
  return setup.steps.some((step) => step.kind === 'name' && step.state === 'running');
}

export function runningScript(setup: SessionSetup): SessionSetup {
  return reached(setup, 'script');
}

export function scriptFailed(setup: SessionSetup, error: string): SessionSetup {
  return { steps: setup.steps.map((step) => (step.kind === 'script' ? { ...step, state: 'failed', error } : step)) };
}

export function startingAgent(setup: SessionSetup): SessionSetup {
  return reached(setup, 'agent');
}

export function failedSetup(setup: SessionSetup, error: string): SessionSetup {
  return {
    steps: setup.steps.map((step) => {
      if (step.kind === 'worktree') return { ...step, state: 'failed', error };
      return (step.kind === 'fetch' || step.kind === 'name') && step.state === 'running' ? { ...step, state: 'waiting' } : step;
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
