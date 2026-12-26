import type { Project, Session, TranscriptItem } from '../../src/shared/api';

export const billingApi: Project = {
  id: 1,
  name: 'billing-api',
  color: 'blue',
  defaultAgent: 'OpenCode',
  branchPrefix: 'loom',
  checkout: { environmentId: 'native', path: '/home/dev/billing-api' },
  forge: { state: 'available', checking: false, kind: 'github', repository: 'acme/billing-api' },
};

export const loom: Project = {
  id: 1,
  name: 'loom',
  color: 'blue',
  defaultAgent: 'OpenCode',
  branchPrefix: 'loom',
  checkout: { environmentId: 'native', path: '/home/dev/loom' },
  forge: { state: 'available', checking: false, kind: 'github', repository: 'theholocoder/loom' },
};

export function projectOnUnknownForge(id: number, name: string): Project {
  return {
    ...billingApi,
    id,
    name,
    checkout: { environmentId: 'native', path: `/home/dev/${name}` },
    forge: { state: 'unknown', checking: false },
  };
}

export const finishedSession: Session = {
  id: 7,
  projectId: 1,
  title: 'Fix the timeout',
  workingCopy: { kind: 'checkout', path: '/home/dev/billing-api' },
  agent: 'OpenCode',
  status: 'waiting',
  waitingReason: 'finished',
  unread: false,
  createdAt: 1,
  updatedAt: 1,
};

export const workingSession: Session = {
  id: 7,
  projectId: 1,
  title: 'Say hello',
  workingCopy: { kind: 'checkout', path: '/home/dev/billing-api' },
  agent: 'OpenCode',
  status: 'working',
  unread: false,
  createdAt: 1,
  updatedAt: 1,
};

export const worktreeSession: Session = {
  ...finishedSession,
  title: 'Fix login',
  workingCopy: { kind: 'worktree', path: '/home/dev/loom/worktrees/billing-api/fix-login' },
  branch: 'loom/fix-login',
};

export function sessionInCheckout(id: number, title: string, change: Partial<Session> = {}): Session {
  return {
    ...finishedSession,
    id,
    title,
    workingCopy: { kind: 'checkout', path: '/home/dev/loom' },
    updatedAt: 1_000 - id,
    ...change,
  };
}

export function sessionStartedAt(id: number, change: Partial<Session> = {}): Session {
  return {
    id,
    projectId: 1,
    title: `Session ${id}`,
    workingCopy: { kind: 'checkout', path: '/home/dev/loom' },
    agent: 'OpenCode',
    status: 'waiting',
    unread: false,
    createdAt: id,
    updatedAt: id,
    ...change,
  };
}

export const NOW = new Date(2026, 10, 11, 10, 42).getTime();
export const HOUR = 3_600_000;

let nextId = 1;
export function sessionAnHourOld(change: Partial<Session> = {}): Session {
  const id = nextId++;
  return {
    ...finishedSession,
    id,
    title: `Session ${id}`,
    workingCopy: { kind: 'checkout', path: '/home/dev/loom' },
    createdAt: NOW - HOUR,
    updatedAt: NOW - 60_000,
    ...change,
  };
}

export function conversationOf(turns: number): TranscriptItem[] {
  return Array.from({ length: turns }, (_, n): TranscriptItem[] => [
    { kind: 'user', id: 2 * n, text: `Question ${n}` },
    { kind: 'agent', id: 2 * n + 1, text: `Answer ${n}`, streaming: false },
  ]).flat();
}
