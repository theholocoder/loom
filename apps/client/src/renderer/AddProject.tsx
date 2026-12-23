import { FolderOpen } from 'lucide-react';
import { createContext, useContext, type ReactNode } from 'react';
import type { Project } from '../shared/api';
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
