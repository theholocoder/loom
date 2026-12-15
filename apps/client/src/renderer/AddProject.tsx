import { FolderOpen } from 'lucide-react';
import { createContext, useContext, type ReactNode } from 'react';
import type { Project } from '../shared/api';
import { Select } from './Popover';
import { SHORTCUTS } from './shortcuts';

export type AddProject = (onAdded?: (project: Project) => void) => void;

export const AddProjectContext = createContext<AddProject>(() => {});

export function useAddProjectThenPick(onPick: (project: Project) => void): () => void {
  const addProject = useContext(AddProjectContext);
  return () => addProject(onPick);
}

export function AddProjectLabel() {
  return (
    <>
      <FolderOpen className="sm" />
      {SHORTCUTS.addProject.label}
    </>
  );
}

export function ProjectSelect({ projects, value, onChange, icon }: { projects: Project[]; value: number; onChange: (id: number) => void; icon?: ReactNode }) {
  const addProject = useAddProjectThenPick((project) => onChange(project.id));
  return (
    <Select
      variant="compact"
      label="Project"
      icon={icon}
      value={value}
      options={projects.map((p) => ({ value: p.id, label: p.name }))}
      action={{ label: <AddProjectLabel />, run: addProject }}
      onChange={onChange}
    />
  );
}
