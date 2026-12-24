import type { Project } from '../shared/api';
import { machineOf, THIS_MACHINE, type MachineNumber } from '../shared/machine-ids';
import { useApi, useTopic } from './api';
import type { MachineChoice } from './MachinePicker';
import { linkProblem, THIS_MACHINE_LABEL, useReachableMachines } from './machines';
import { identityOf, sameProject, useShownProjects, type ShownProject } from './shown-projects';

export interface StartingPlace {
  project: ShownProject;
  insteadOf?: MachineNumber;
}

export interface SessionPlaces {
  machinesFor: (project: ShownProject) => MachineChoice[];
  on: (project: ShownProject, machine: MachineNumber) => ShownProject | undefined;
  startFrom: (project: ShownProject) => StartingPlace;
  whyNot: (project: ShownProject, machine: MachineNumber) => string | undefined;
  remember: (project: Project) => void;
}

export function useSessionPlaces(): SessionPlaces {
  const api = useApi();
  const projects = useShownProjects() ?? [];
  const lastMachines = useTopic('settings')?.lastMachines ?? {};
  const linked = useReachableMachines();
  const linkedAs = (number: MachineNumber) => linked.find((machine) => machine.number === number);

  const on = (project: ShownProject, machine: MachineNumber) => sameProject(project, projects).find(({ id }) => machineOf(id) === machine);

  const whyNot = (project: ShownProject, number: MachineNumber): string | undefined => {
    const machine = linkedAs(number);
    const problem = machine?.link && linkProblem(machine.link, machine.name);
    if (problem) return problem;
    if (on(project, number)) return undefined;
    if (number === THIS_MACHINE) return 'This machine no longer has this Project.';
    return machine ? `${machine.name} no longer has this Project.` : 'This machine is no longer linked.';
  };

  const machinesFor = (project: ShownProject): MachineChoice[] => {
    const mayBeElsewhere = identityOf(project) !== null;
    return [{ number: THIS_MACHINE, name: THIS_MACHINE_LABEL }, ...linked]
      .filter(({ number }) => on(project, number) || number === machineOf(project.id) || (mayBeElsewhere && linkedAs(number) && linkedAs(number)!.link!.state !== 'connected'))
      .map(({ number, name }) => ({ number, name, problem: whyNot(project, number) }));
  };

  const startFrom = (project: ShownProject): StartingPlace => {
    const ready = sameProject(project, projects)
      .filter(({ id }) => whyNot(project, machineOf(id)) === undefined)
      .sort((a, b) => a.id - b.id);
    const identity = identityOf(project);
    const last = identity === null ? undefined : lastMachines[identity];
    const there = last === undefined ? undefined : ready.find(({ id }) => machineOf(id) === last);
    if (there) return { project: there };
    const found = ready[0] ?? project;
    const moved = last !== undefined && linkedAs(last) !== undefined && machineOf(found.id) !== last;
    return { project: found, ...(moved && { insteadOf: last }) };
  };

  const remember = (project: Project) => {
    const identity = identityOf(project);
    const machine = machineOf(project.id);
    if (linked.length === 0 || identity === null || lastMachines[identity] === machine) return;
    api.invoke('settings.set', { lastMachines: { [identity]: machine } }).catch((error: unknown) => console.error('could not keep the machine last used:', error));
  };

  return { machinesFor, on, startFrom, whyNot, remember };
}
