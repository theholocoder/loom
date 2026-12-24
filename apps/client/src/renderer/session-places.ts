import type { Project } from '../shared/api';
import { machineOf, THIS_MACHINE, type MachineNumber } from '../shared/machine-ids';
import { useApi, useTopic } from './api';
import type { MachineChoice } from './MachinePicker';
import { linkProblem, THIS_MACHINE_LABEL, useUsableMachines } from './machines';
import { sameProject, sharedIdentity, useShownProjects, type ShownProject } from './shown-projects';

interface Purpose {
  forIssue?: boolean;
}

export interface StartingPlace {
  project: ShownProject;
  insteadOf?: { machine: MachineNumber; purpose: Purpose };
}

export interface SessionPlaces {
  machinesFor: (project: ShownProject) => MachineChoice[];
  isHereOrLinked: (machine: MachineNumber) => boolean;
  nameOf: (machine: MachineNumber) => string;
  on: (project: ShownProject, machine: MachineNumber) => ShownProject | undefined;
  startFrom: (project: ShownProject, purpose?: Purpose) => StartingPlace;
  toReadIssues: (project: ShownProject) => StartingPlace | undefined;
  whyNot: (project: ShownProject, machine: MachineNumber, purpose?: Purpose) => string | undefined;
  remember: (project: Project) => void;
}

export function useSessionPlaces(): SessionPlaces {
  const api = useApi();
  const projects = useShownProjects() ?? [];
  const lastMachines = useTopic('settings')?.lastMachines ?? {};
  const linked = useUsableMachines();
  const linkedAs = (number: MachineNumber) => linked.find((machine) => machine.number === number);
  const isHereOrLinked = (number: MachineNumber) => number === THIS_MACHINE || linkedAs(number) !== undefined;
  const nameOf = (number: MachineNumber) => (number === THIS_MACHINE ? THIS_MACHINE_LABEL : (linkedAs(number)?.name ?? 'Unlinked machine'));

  const on = (project: ShownProject, machine: MachineNumber) => sameProject(project, projects).find(({ id }) => machineOf(id) === machine);

  const whyNot = (project: ShownProject, number: MachineNumber, { forIssue = false }: Purpose = {}): string | undefined => {
    const machine = linkedAs(number);
    const problem = machine && linkProblem(machine.link, machine.name);
    if (problem) return problem;
    const there = on(project, number);
    if (!there) return isHereOrLinked(number) ? `${nameOf(number)} no longer has this Project.` : 'That machine is no longer linked.';
    return forIssue && there.forge.state !== 'available' ? `${nameOf(number)} can’t read the issues of this Project.` : undefined;
  };

  const machinesFor = (project: ShownProject): MachineChoice[] => {
    const own = machineOf(project.id);
    const away = sharedIdentity(project, projects) === null ? [] : linked.filter(({ link }) => link.state !== 'connected').map(({ number }) => number);
    const numbers = new Set([...sameProject(project, projects).map(({ id }) => machineOf(id)), own, ...away]);
    return [...numbers].sort((a, b) => a - b).map((number) => ({ number, name: nameOf(number), problem: whyNot(project, number) }));
  };

  const startFrom = (project: ShownProject, purpose: Purpose = {}): StartingPlace => {
    const places = sameProject(project, projects).sort((a, b) => a.id - b.id);
    const readyFor = (wanted: Purpose) => places.filter(({ id }) => whyNot(project, machineOf(id), wanted) === undefined);
    const fit = readyFor(purpose);
    const ready = fit.length > 0 ? fit : readyFor({});
    const identity = sharedIdentity(project, projects);
    const last = identity === null ? undefined : lastMachines[identity];
    const found = ready.find(({ id }) => machineOf(id) === last) ?? ready[0] ?? project;
    const moved = last !== undefined && isHereOrLinked(last) && machineOf(found.id) !== last;
    return { project: found, ...(moved && { insteadOf: { machine: last, purpose } }) };
  };

  const toReadIssues = (project: ShownProject): StartingPlace | undefined => {
    const purpose = { forIssue: true };
    const canRead = ({ id }: ShownProject) => whyNot(project, machineOf(id), purpose) === undefined;
    const { project: other } = startFrom(project, purpose);
    return canRead(project) || !canRead(other) ? undefined : { project: other, insteadOf: { machine: machineOf(project.id), purpose } };
  };

  const remember = (project: Project) => {
    const identity = sharedIdentity(project, projects);
    const machine = machineOf(project.id);
    if (linked.length === 0 || identity === null || lastMachines[identity] === machine) return;
    api.invoke('settings.set', { lastMachines: { [identity]: machine } }).catch((error: unknown) => console.error('could not keep the machine last used:', error));
  };

  return { machinesFor, isHereOrLinked, nameOf, on, startFrom, toReadIssues, whyNot, remember };
}
