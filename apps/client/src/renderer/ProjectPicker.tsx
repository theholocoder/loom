import { ChevronDown } from 'lucide-react';
import { useEffect, useId, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import type { Project } from '../shared/api';
import { MachineTag } from './machines';
import { AddProjectLabel, useAddProjectThenPick } from './AddProject';
import { Popover, stepIndex } from './Popover';
import { ProjectAvatar } from './ProjectAvatar';
import { Scrim } from './page-cover';

export function filterProjects(projects: Project[], filter: string): Project[] {
  const needle = filter.trim().toLowerCase();
  if (!needle) return projects;
  return projects.filter((p) => p.name.toLowerCase().includes(needle) || p.checkout.path.toLowerCase().includes(needle));
}

interface ProjectChoice {
  projects: Project[];
  highlightedId?: number;
  onPick: (project: Project) => void;
  onClose: () => void;
}

export function ProjectPicker(choice: ProjectChoice) {
  const { onClose } = choice;
  return (
    <Scrim onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div
        className="popover project-options picker-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Pick a Project"
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          event.preventDefault();
          onClose();
        }}
      >
        <ProjectOptions {...choice} />
      </div>
    </Scrim>
  );
}

export function ProjectSelect({ projects, selected, onChange }: { projects: Project[]; selected: Project; onChange: (id: number) => void }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  return (
    <>
      <button ref={trigger} type="button" className="pick select select-compact" title="Project" aria-label="Project" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)}>
        <ProjectAvatar project={selected} size={18} />
        <b>{selected.name}</b>
        <MachineTag id={selected.id} />
        <ChevronDown className="chev" aria-hidden />
      </button>
      {open && (
        <Popover anchor={trigger} role="dialog" label="Project" className="project-options project-popover" maxHeight={400} keepSide onClose={() => setOpen(false)}>
          <ProjectOptions
            projects={projects}
            highlightedId={selected.id}
            onClose={close}
            onPick={(project) => {
              close();
              if (project.id !== selected.id) onChange(project.id);
            }}
          />
        </Popover>
      )}
    </>
  );
}

function ProjectOptions({ projects, highlightedId, onPick, onClose }: ProjectChoice) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [filter, setFilter] = useState('');
  const [active, setActive] = useState(() => Math.max(0, projects.findIndex((p) => p.id === highlightedId)));
  const matches = filterProjects(projects, filter);
  const count = matches.length + 1;
  const highlighted = stepIndex(active, count);
  const addProject = useAddProjectThenPick(onPick);
  const add = () => {
    onClose();
    addProject();
  };
  const choose = (index: number) => (index < matches.length ? onPick(matches[index]!) : add());
  const optionId = (index: number) => `${id}-option-${index}`;

  const keepFocusInFilter = (event: MouseEvent) => event.preventDefault();
  const option = (index: number) => ({
    id: optionId(index),
    role: 'option',
    'aria-selected': index === highlighted,
    onMouseMove: () => index !== highlighted && setActive(index),
    onMouseDown: keepFocusInFilter,
    onClick: () => choose(index),
  });

  useEffect(() => input.current?.focus(), []);
  useEffect(() => {
    document.getElementById(optionId(highlighted))?.scrollIntoView?.({ block: 'nearest' });
  });

  const onFilterKey = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return event.stopPropagation();
    if (event.key === 'ArrowDown') setActive(stepIndex(highlighted + 1, count));
    else if (event.key === 'ArrowUp') setActive(stepIndex(highlighted - 1, count));
    else if (event.key === 'Enter') choose(highlighted);
    else if (event.key !== 'Tab') return;
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <>
      <input
        ref={input}
        role="combobox"
        aria-label="Filter Projects"
        aria-expanded
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        aria-activedescendant={optionId(highlighted)}
        data-autofocus
        placeholder="Filter Projects by name or path…"
        value={filter}
        onChange={(event) => {
          setFilter(event.target.value);
          setActive(0);
        }}
        onKeyDown={onFilterKey}
      />
      {matches.length === 0 && <div className="muted picker-empty">No matching Project.</div>}
      <div id={`${id}-list`} role="listbox" aria-label="Projects">
        {matches.map((project, index) => (
          <div key={project.id} {...option(index)}>
            <ProjectAvatar project={project} size={24} />
            <span className="picker-text">
              <span className="row">
                <b className="picker-name ellipsis">{project.name}</b>
                <MachineTag id={project.id} />
              </span>
              <span className="picker-path tech muted ellipsis" title={project.checkout.path}>
                {project.checkout.path}
              </span>
            </span>
          </div>
        ))}
        <div className="option-action" {...option(matches.length)}>
          <AddProjectLabel />
        </div>
      </div>
    </>
  );
}
