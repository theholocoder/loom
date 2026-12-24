import type { Project } from '../shared/api';
import { machineOf, machineOfName, THIS_MACHINE, type MachineNumber } from '../shared/machine-ids';
import { useApi, useTopic } from './api';
import { CLONE_FEATURE } from '../shared/machines';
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
  whyNotClone: (project: ShownProject, machine: MachineNumber) => string | undefined;
  whyNot: (project: ShownProject, machine: MachineNumber, purpose?: Purpose) => string | undefined;
  remember: (project: Project) => void;
}

export function useSessionPlaces(): SessionPlaces {
  const api = useApi();
  const projects = useShownProjects() ?? [];
  const lastMachines = useTopic('settings')?.lastMachines ?? {};
  const linked = useUsableMachines();
  const clones = useTopic('clones') ?? [];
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

  const canClone = (number: MachineNumber) => number === THIS_MACHINE || !!linkedAs(number)?.features?.includes(CLONE_FEATURE);

  const whyNotClone = (project: ShownProject, number: MachineNumber): string | undefined => {
    for (const end of [linkedAs(machineOf(project.id)), linkedAs(number)]) {
      const problem = end && linkProblem(end.link, end.name);
      if (problem) return problem;
    }
    if (!isHereOrLinked(number)) return 'That machine is no longer linked.';
    if (sharedIdentity(project, projects) === null) return 'Loom can’t clone a Project without an origin of its own.';
    if (![machineOf(project.id), number].every(canClone)) return `Update Loom on ${nameOf(canClone(number) ? machineOf(project.id) : number)} to clone this Project.`;
    const underWay = clones.some((clone) => clone.state !== 'failed' && machineOfName(clone.environmentId) === number && sameProject(project, projects).some(({ id }) => id === clone.projectId));
    return underWay ? 'Loom is already cloning it there.' : undefined;
  };

  const machinesFor = (project: ShownProject): MachineChoice[] => {
    const own = machineOf(project.id);
    const away = sharedIdentity(project, projects) === null ? [] : linked.filter(({ link }) => link.state !== 'connected').map(({ number }) => number);
    const having = new Set([...sameProject(project, projects).map(({ id }) => machineOf(id)), own, ...away]);
    const lacking = [THIS_MACHINE, ...linked.map(({ number }) => number)].filter((number) => !having.has(number) && canClone(own) && canClone(number) && sharedIdentity(project, projects) !== null);
    const places: MachineChoice[] = [
      ...[...having].map((number) => ({ number, name: nameOf(number), problem: whyNot(project, number) })),
      ...lacking.map((number) => ({ number, name: nameOf(number), detail: 'Loom clones the Project there', problem: whyNotClone(project, number) })),
    ];
    return places.sort((a, b) => a.number - b.number);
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

  return { machinesFor, isHereOrLinked, nameOf, on, startFrom, toReadIssues, whyNotClone, whyNot, remember };
}
