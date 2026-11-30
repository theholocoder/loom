import type { AgentCommand, AgentStatus, BridgeInfo, ModelChoice } from '../../shared/api';
import type { BridgeCall } from '../environments/exec';
import type { AgentAdapter } from './adapter';

export interface CheckoutOffer {
  models: ModelChoice[];
  commands: AgentCommand[];
}

/** The Environment an agent is checked in. */
export interface DetectContext {
  /** Its bridge, as its handshake reported it. */
  bridge: BridgeInfo;
  /** Whether it is this machine's own, where its bridge reads this machine's files. */
  local: boolean;
  /** Shows a state the check goes through before it ends, such as installing. */
  report(status: Omit<AgentStatus, 'checking'>): void;
}

export interface Agent {
  readonly name: string;
  readonly adapter: AgentAdapter;
  detect(call: BridgeCall, context: DetectContext): Promise<Omit<AgentStatus, 'checking'>>;
  probeCheckout(call: BridgeCall, directory: string): Promise<CheckoutOffer>;
}

export class Agents {
  private readonly byName: ReadonlyMap<string, Agent>;

  constructor(agents: readonly Agent[]) {
    if (agents.length === 0) throw new Error('Loom needs an agent to run Sessions on');
    this.byName = new Map(agents.map((agent) => [agent.name, agent]));
    if (this.byName.size !== agents.length) throw new Error('two agents have the same name');
  }

  get forNewSessions(): Agent {
    return this.all()[0]!;
  }

  find(name: string): Agent | undefined {
    return this.byName.get(name);
  }

  get(name: string): Agent {
    const agent = this.find(name);
    if (!agent) throw new Error(`Loom can't run ${name}.`);
    return agent;
  }

  all(): Agent[] {
    return [...this.byName.values()];
  }
}
