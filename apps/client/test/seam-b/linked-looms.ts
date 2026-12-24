import type { EnvironmentStatus, Project, Session } from '../../src/shared/api';
import { idOnMachine, nameOnMachine } from '../../src/shared/machine-ids';
import type { LinkedMachine, LinkState, MachineInView, Machines } from '../../src/shared/machines';

export const DESK = 1;
export const LAPTOP = 2;
export const desk: MachineInView = { number: DESK, name: 'desk', reconnecting: false };
export const laptop: MachineInView = { number: LAPTOP, name: 'laptop', reconnecting: false };

export const LOOM_ORIGIN = 'git@github.com:theholocoder/loom.git';

export function project(id: number, name: string, remote?: string, change: Partial<Project> = {}): Project {
  return {
    id,
    name,
    color: 'blue',
    defaultAgent: 'OpenCode',
    branchPrefix: 'loom',
    checkout: { environmentId: 'native', path: `/home/dev/${name}` },
    forge: { state: 'available', checking: false, kind: 'github', host: 'github.com', repository: 'theholocoder/loom', ...(remote && { remote }) },
    ...change,
  };
}

export function onMachine(machine: number, own: Project): Project {
  return { ...own, id: idOnMachine(machine, own.id), checkout: { ...own.checkout, environmentId: nameOnMachine(machine, own.checkout.environmentId) } };
}

let clock = 0;

export function session(id: number, title: string, change: Partial<Session> = {}): Session {
  return {
    id,
    projectId: 1,
    title,
    workingCopy: { kind: 'worktree', path: `/home/dev/worktrees/${id}` },
    branch: `loom/${id}`,
    agent: 'OpenCode',
    status: 'waiting',
    waitingReason: 'finished',
    unread: false,
    createdAt: 1,
    updatedAt: 1_000 - ++clock,
    ...change,
  };
}

export const here = project(1, 'loom', LOOM_ORIGIN);
export const there = onMachine(DESK, project(1, 'loom-on-desk', 'https://github.com/TheHolocoder/loom', { color: 'orange' }));
export const fixLogin = session(7, 'Fix login');
export const deskId = idOnMachine(DESK, 7);
export const addExport = session(deskId, 'Add export', { projectId: there.id });

export const environment = (id: string, change: Partial<EnvironmentStatus> = {}): EnvironmentStatus => ({ id, label: 'Linux', state: 'connected', agents: [{ name: 'OpenCode', state: 'ready', path: 'opencode' }], ...change }) as EnvironmentStatus;

export function linkedMachine({ number, name }: Pick<MachineInView, 'number' | 'name'>, link: LinkState = { state: 'connected' }, change: Partial<LinkedMachine> = {}): LinkedMachine {
  return { number, name, address: '192.168.1.20', link, reachesThis: false, ...change };
}

export const linkedTo = (...linked: LinkedMachine[]): Machines => ({ access: { on: false, name: 'workstation', port: 24618, addresses: [], code: null }, linked });
