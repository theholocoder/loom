// Picking the Project a new Session starts in: a modal centred on the window,
// its filter keeping the focus while the arrow keys move the highlight
// (aria-activedescendant). Themed like the popovers (`.popover`, popover.css).
import { useEffect, useId, useRef, useState, type MouseEvent } from 'react';
import type { Project } from '../shared/api';
import { AddProjectLabel, useAddProjectThenPick } from './AddProject';
import { stepIndex } from './Popover';
import { ProjectAvatar } from './ProjectAvatar';

/** The Projects whose name or checkout path contains the filter, ignoring case. */
export function filterProjects(projects: Project[], filter: string): Project[] {
  const needle = filter.trim().toLowerCase();
  if (!needle) return projects;
  return projects.filter((p) => p.name.toLowerCase().includes(needle) || p.checkout.path.toLowerCase().includes(needle));
}

/**
 * `highlightedId` is the Project highlighted at first, if listed; else the
 * first. The list ends with adding a Project, which closes it and picks the
 * Project once added. Escape or a click on the backdrop closes it; the caller
 * puts focus back on its trigger.
 */
export function ProjectPicker({
  projects,
  highlightedId,
  onPick,
  onClose,
}: {
  projects: Project[];
  highlightedId?: number;
  onPick: (project: Project) => void;
  onClose: () => void;
}) {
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

  return (
    <div className="scrim" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div
        className="popover picker-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Pick a Project"
        onKeyDown={(event) => {
          if (event.key === 'Escape') onClose();
          else if (event.key === 'ArrowDown') setActive(stepIndex(highlighted + 1, count));
          else if (event.key === 'ArrowUp') setActive(stepIndex(highlighted - 1, count));
          else if (event.key === 'Enter') choose(highlighted);
          else if (event.key !== 'Tab') return; // The filter is the dialog's only stop: Tab stays put.
          event.preventDefault();
        }}
      >
        <input
          ref={input}
          role="combobox"
          aria-label="Filter Projects"
          aria-expanded
          aria-controls={`${id}-list`}
          aria-autocomplete="list"
          aria-activedescendant={optionId(highlighted)}
          placeholder="Filter Projects by name or path…"
          value={filter}
          onChange={(event) => {
            setFilter(event.target.value);
            setActive(0);
          }}
        />
        {matches.length === 0 && <div className="muted picker-empty">No matching Project.</div>}
        <div id={`${id}-list`} role="listbox" aria-label="Projects">
          {matches.map((project, index) => (
            <div key={project.id} {...option(index)}>
              <ProjectAvatar project={project} size={24} />
              <span className="picker-text">
                <b className="picker-name ellipsis">{project.name}</b>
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
      </div>
    </div>
  );
}
