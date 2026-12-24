import { TriangleAlert } from 'lucide-react';
import { Component, type ReactNode } from 'react';
import { LinkedMachines } from './MachinesSettings';

export class WindowProblem extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="window-problem" role="alert" aria-labelledby="window-problem-title">
        <h1 id="window-problem-title">
          <TriangleAlert /> Loom couldn't show this window
        </h1>
        <p>Your Sessions keep running. If this began after you linked a machine, remove it below, then try again.</p>
        <button type="button" className="primary" onClick={() => this.setState({ failed: false })}>
          Try again
        </button>
        <LinkedMachines />
      </div>
    );
  }
}
