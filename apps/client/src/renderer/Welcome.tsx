import { FolderOpen } from 'lucide-react';
import { Logo } from './Logo';
import { useOwnEnvironments } from './machines';
import { anyAgentReady, EnvironmentCheck, useAgentCheck } from './Settings';
import { SHORTCUTS } from './shortcuts';

export function Welcome({ onAddProject, onOpenSettings }: { onAddProject: () => void; onOpenSettings: () => void }) {
  useAgentCheck();
  const ready = anyAgentReady(useOwnEnvironments());
  return (
    <main className="main" aria-label="Session">
      <section className="welcome" aria-label="Welcome">
        <h1>
          <Logo /> Welcome to Loom
        </h1>
        <p className="muted">Loom runs coding agents on your own machine, one Session per piece of work, each in its own worktree of a Project: a git checkout you add from this machine, or a folder without git, where they all work in the folder itself.</p>
        <button className="primary" type="button" onClick={onAddProject}>
          <FolderOpen className="sm" />
          {SHORTCUTS.addProject.label}
        </button>
        <h2>{ready ? 'A coding agent is ready' : 'Ready to run a coding agent?'}</h2>
        <EnvironmentCheck />
        <p className="muted">Settings has the full check, and Reload for tools installed since Loom started.</p>
        <button className="link" type="button" onClick={onOpenSettings}>
          Open Settings
        </button>
      </section>
    </main>
  );
}
