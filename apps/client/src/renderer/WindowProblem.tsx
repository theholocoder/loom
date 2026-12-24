import { TriangleAlert } from 'lucide-react';
import { Component, useState, type ReactNode } from 'react';
import { useTopic } from './api';
import { LinkedMachines } from './MachinesSettings';

function WhenLinked({ children }: { children: ReactNode }) {
  const linked = !!useTopic('machines')?.linked.length;
  const [wasLinked, setWasLinked] = useState(linked);
  if (linked && !wasLinked) setWasLinked(true);
  return wasLinked && children;
}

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
        <p>
          Your Sessions keep running.
          <WhenLinked> If this began after you linked a machine, remove it below, then try again.</WhenLinked>
        </p>
        <button type="button" className="primary" onClick={() => this.setState({ failed: false })}>
          Try again
        </button>
        <WhenLinked>
          <LinkedMachines />
        </WhenLinked>
      </div>
    );
  }
}
